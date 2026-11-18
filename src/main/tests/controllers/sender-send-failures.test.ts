import { afterEach, describe, expect, it, jest } from '@jest/globals'

jest.mock('electron', () => ({
  app: { getPath: jest.fn(() => '/tmp/photonics-test') },
}))

const pushed: Array<{ channel: string; payload: unknown }> = []
jest.mock('../../utils/windowUtils', () => ({
  sendToAllWindows: (channel: string, payload: unknown) => pushed.push({ channel, payload }),
  hasBrowserWindows: () => false,
  mainRuntimeBroadcaster: { emit: jest.fn() },
}))

jest.mock('dgram', () => {
  const { FakeUdpSocket } = jest.requireActual<
    typeof import('../../../photonics-dmx/tests/helpers/fakeUdpSocket')
  >('../../../photonics-dmx/tests/helpers/fakeUdpSocket')
  return { Socket: FakeUdpSocket, createSocket: (options: unknown) => new FakeUdpSocket(options) }
})

import { SenderLifecycleController } from '../../controllers/SenderLifecycleController'
import { clearSenderErrorTracking } from '../../senderErrorTracking'
import type { SenderManager } from '../../../photonics-dmx/controllers/SenderManager'
import type { SacnSenderConfig } from '../../../photonics-dmx/types'
import { noopRuntimeBroadcaster } from '../../../photonics-dmx/runtime/broadcaster'
import { fakeSockets, type FakeUdpSocket } from '../../../photonics-dmx/tests/helpers/fakeUdpSocket'
import { OutputPacing } from '../../../photonics-dmx/controllers/outputPacing'
import { NETWORK_SENDER_RECOVERY_MS } from '../../../shared/dmxOutputRefresh'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import { setLogSink, type LogEntry } from '../../../shared/logger'
import { ArtNetSender } from '../../../photonics-dmx/senders/ArtNetSender'
import { stubConfig } from './lifecycleStub'

const ARTNET_HOST = '10.0.0.5'

let senders: SenderManager | null = null

afterEach(async () => {
  await senders?.disableAllSenders()
  senders = null
  fakeSockets.length = 0
  pushed.length = 0
  jest.useRealTimers()
  jest.restoreAllMocks()
  setLogSink(undefined)
})

function netError(code: string, address: string, port: number): Error {
  return Object.assign(new Error(`send ${code} ${address}:${port}`), {
    code,
    errno: -55,
    syscall: 'send',
    address,
    port,
  })
}

function lifecycle(): SenderLifecycleController {
  const controller = new SenderLifecycleController(
    () => stubConfig(),
    { broadcaster: noopRuntimeBroadcaster(), hasReceivers: () => true },
    new OutputPacing(),
  )
  controller.setSenderErrorTrackingCallback(clearSenderErrorTracking)
  senders = controller.getSenderManager()
  return controller
}

/** sACN with no throttle and no resends, so each frame goes straight to the socket. */
const SACN_CONFIG: SacnSenderConfig = {
  sender: 'sacn',
  universe: 1,
  maxOutputRate: 0,
  minRefreshRate: 0,
}

async function runningSacn(): Promise<{ senders: SenderManager; socket: FakeUdpSocket }> {
  const running = lifecycle().getSenderManager()
  await running.enableSender('sacn', 'sacn', SACN_CONFIG)
  return { senders: running, socket: fakeSockets.find((s) => s.bound === 5568)! }
}

/** Each datagram `socket` is asked to send from here on is answered through `fail`. */
function failEverySend(
  socket: FakeUdpSocket,
  fail: (callback: (err: Error | null) => void) => void,
): void {
  socket.send.mockImplementation((...args: unknown[]) => {
    const callback = args.find(
      (arg): arg is (err: Error | null) => void => typeof arg === 'function',
    )
    const addressAt = args.findLastIndex((arg) => typeof arg === 'string')
    socket.sends.push({ port: args[addressAt - 1], address: args[addressAt], callback })
    if (callback) setImmediate(() => fail(callback))
  })
}

/** Sends a frame every `stepMs` for `ms` of fake time. */
async function sendFor(running: SenderManager, id: 'sacn' | 'artnet', ms: number): Promise<void> {
  const stepMs = 25
  for (let at = 0; at < ms; at += stepMs) {
    void running.send(id, { 1: at % 256, 2: 255 })
    await jest.advanceTimersByTimeAsync(stepMs)
  }
}

/** Long enough for frames that get through to end a failing run. */
const RECOVERED_MS = NETWORK_SENDER_RECOVERY_MS + 200

const pushesOn = (channel: string): unknown[] =>
  pushed.filter((push) => push.channel === channel).map((push) => push.payload)

describe('sACN through a failed send', () => {
  it('stays on and puts the next frames on the socket after one ENOBUFS', async () => {
    const { senders: running, socket } = await runningSacn()

    const first = running.send('sacn', { 1: 255, 2: 255, 3: 255, 4: 255 })
    socket.sends[socket.sends.length - 1].callback?.(netError('ENOBUFS', '239.255.0.1', 5568))
    expect(await first).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 50))

    const sendsBefore = socket.sends.length
    const later: boolean[] = []
    for (let i = 0; i < 44; i++) {
      later.push(await running.send('sacn', { 1: i, 2: 0, 3: 0, 4: 255 }))
    }

    expect(running.isSenderEnabled('sacn')).toBe(true)
    expect(socket.closed).toBe(false)
    expect(socket.sends.length - sendsBefore).toBe(44)
    expect(later.every(Boolean)).toBe(true)
    expect(pushesOn(RENDERER_RECEIVE.SENDER_NETWORK_ERROR)).toEqual([])
  })

  it('tells the renderer it is not reaching the network, then that it recovered', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] })
    const { senders: running, socket } = await runningSacn()

    const first = running.send('sacn', { 1: 255 })
    socket.sends[socket.sends.length - 1].callback?.(netError('ENOBUFS', '239.255.0.1', 5568))
    await first
    await sendFor(running, 'sacn', RECOVERED_MS)

    expect(pushesOn(RENDERER_RECEIVE.SENDER_NETWORK_STATE)).toEqual([
      { sender: 'sacn', failing: true, error: 'send ENOBUFS 239.255.0.1:5568' },
      { sender: 'sacn', failing: false },
    ])
  })

  it('turns itself off with one toast once every send has failed for five seconds', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] })
    jest.advanceTimersByTime(1000)
    const { senders: running, socket } = await runningSacn()
    failEverySend(socket, (callback) => callback(netError('ENOBUFS', '239.255.0.1', 5568)))

    await sendFor(running, 'sacn', 4800)
    expect(running.isSenderEnabled('sacn')).toBe(true)
    expect(pushesOn(RENDERER_RECEIVE.SENDER_NETWORK_ERROR)).toEqual([])

    await sendFor(running, 'sacn', 500)
    await jest.advanceTimersByTimeAsync(500)

    expect(running.isSenderEnabled('sacn')).toBe(false)
    expect(pushesOn(RENDERER_RECEIVE.SENDER_NETWORK_ERROR)).toEqual([
      { sender: 'sacn', error: 'send ENOBUFS 239.255.0.1:5568', autoDisabled: true },
    ])
  })
})

describe('sACN not reaching the network when a window reads the sender status', () => {
  it('reports the open run until frames have got through for the recovery period', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] })
    const controller = lifecycle()
    const running = controller.getSenderManager()
    await running.enableSender('sacn', 'sacn', SACN_CONFIG)
    const socket = fakeSockets.find((s) => s.bound === 5568)!

    const first = running.send('sacn', { 1: 255 })
    socket.sends[socket.sends.length - 1].callback?.(netError('ENOBUFS', '239.255.0.1', 5568))
    await first
    expect(controller.getSendersNotReachingNetwork()).toEqual({
      sacn: 'send ENOBUFS 239.255.0.1:5568',
    })

    await sendFor(running, 'sacn', 500)
    expect(controller.getSendersNotReachingNetwork()).toEqual({
      sacn: 'send ENOBUFS 239.255.0.1:5568',
    })

    await sendFor(running, 'sacn', RECOVERED_MS)
    expect(controller.getSendersNotReachingNetwork()).toEqual({})
  })
})

describe('sACN starting a fresh five seconds of failed sends', () => {
  const unreachable = (callback: (err: Error | null) => void): void =>
    callback(netError('ENOBUFS', '239.255.0.1', 5568))

  it('starts them again once frames have got through for the recovery period', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] })
    jest.advanceTimersByTime(1000)
    const { senders: running, socket } = await runningSacn()
    let reachable = false
    failEverySend(socket, (callback) => (reachable ? callback(null) : unreachable(callback)))

    await sendFor(running, 'sacn', 4000)
    reachable = true
    await sendFor(running, 'sacn', RECOVERED_MS)
    reachable = false
    await sendFor(running, 'sacn', 4800)

    expect(running.isSenderEnabled('sacn')).toBe(true)
    expect(pushesOn(RENDERER_RECEIVE.SENDER_NETWORK_ERROR)).toEqual([])
    expect(pushesOn(RENDERER_RECEIVE.SENDER_NETWORK_STATE)).toEqual([
      { sender: 'sacn', failing: true, error: 'send ENOBUFS 239.255.0.1:5568' },
      { sender: 'sacn', failing: false },
      { sender: 'sacn', failing: true, error: 'send ENOBUFS 239.255.0.1:5568' },
    ])

    await sendFor(running, 'sacn', 500)
    await jest.advanceTimersByTimeAsync(500)

    expect(running.isSenderEnabled('sacn')).toBe(false)
    expect(pushesOn(RENDERER_RECEIVE.SENDER_NETWORK_ERROR)).toHaveLength(1)
  })

  it.each([
    ['the user switches it off', (running: SenderManager) => running.disableSender('sacn')],
    ['every sender is switched off', (running: SenderManager) => running.disableAllSenders()],
  ])('ends the run when %s, and starts them again when it is switched back on', async (_, off) => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] })
    jest.advanceTimersByTime(1000)
    const { senders: running, socket } = await runningSacn()
    failEverySend(socket, unreachable)
    await sendFor(running, 'sacn', 4000)

    const stopping = off(running)
    await jest.advanceTimersByTimeAsync(500)
    await stopping

    expect(pushesOn(RENDERER_RECEIVE.SENDER_NETWORK_STATE)).toEqual([
      { sender: 'sacn', failing: true, error: 'send ENOBUFS 239.255.0.1:5568' },
      { sender: 'sacn', failing: false },
    ])

    const enabling = running.enableSender('sacn', 'sacn', SACN_CONFIG)
    await jest.advanceTimersByTimeAsync(500)
    await enabling
    failEverySend(fakeSockets.findLast((s) => s.bound === 5568)!, unreachable)
    await sendFor(running, 'sacn', 2000)

    expect(running.isSenderEnabled('sacn')).toBe(true)
    expect(pushesOn(RENDERER_RECEIVE.SENDER_NETWORK_ERROR)).toEqual([])
    expect(pushesOn(RENDERER_RECEIVE.SENDER_NETWORK_STATE)).toEqual([
      { sender: 'sacn', failing: true, error: 'send ENOBUFS 239.255.0.1:5568' },
      { sender: 'sacn', failing: false },
      { sender: 'sacn', failing: true, error: 'send ENOBUFS 239.255.0.1:5568' },
    ])
  })
})

describe('sACN to a destination that does not resolve', () => {
  const HOST = 'lighting-node.local'

  /** The error Node's dgram hands a send callback when the destination name does not resolve. */
  const lookupError = (): Error =>
    Object.assign(new Error(`getaddrinfo ENOTFOUND ${HOST}`), {
      code: 'ENOTFOUND',
      errno: -3008,
      syscall: 'getaddrinfo',
      hostname: HOST,
    })
  const unresolved = (callback: (err: Error | null) => void): void => callback(lookupError())

  async function unicastSacn(): Promise<{ senders: SenderManager; socket: FakeUdpSocket }> {
    const running = lifecycle().getSenderManager()
    await running.enableSender('sacn', 'sacn', {
      ...SACN_CONFIG,
      useUnicast: true,
      unicastDestination: HOST,
    })
    return { senders: running, socket: fakeSockets.find((s) => s.bound === 5568)! }
  }

  it('stays on and tells the renderer it is not reaching the network, with no toast', async () => {
    const { senders: running, socket } = await unicastSacn()
    failEverySend(socket, unresolved)

    for (let i = 0; i < 10; i++) await running.send('sacn', { 1: i })

    expect(running.isSenderEnabled('sacn')).toBe(true)
    expect(pushesOn(RENDERER_RECEIVE.SENDER_NETWORK_STATE)).toEqual([
      { sender: 'sacn', failing: true, error: `getaddrinfo ENOTFOUND ${HOST}` },
    ])
    expect(pushesOn(RENDERER_RECEIVE.SENDER_ERROR)).toEqual([])
    expect(pushesOn(RENDERER_RECEIVE.SENDER_NETWORK_ERROR)).toEqual([])
  })

  it('turns itself off with one toast once it has not resolved for five seconds', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] })
    jest.advanceTimersByTime(1000)
    const { senders: running, socket } = await unicastSacn()
    failEverySend(socket, unresolved)

    await sendFor(running, 'sacn', 4800)
    expect(running.isSenderEnabled('sacn')).toBe(true)

    await sendFor(running, 'sacn', 500)
    await jest.advanceTimersByTimeAsync(500)

    expect(running.isSenderEnabled('sacn')).toBe(false)
    expect(pushesOn(RENDERER_RECEIVE.SENDER_ERROR)).toEqual([])
    expect(pushesOn(RENDERER_RECEIVE.SENDER_NETWORK_ERROR)).toEqual([
      { sender: 'sacn', error: `getaddrinfo ENOTFOUND ${HOST}`, autoDisabled: true },
    ])
  })

  it('starts the five seconds again once the destination resolves', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] })
    jest.advanceTimersByTime(1000)
    const { senders: running, socket } = await unicastSacn()
    let resolves = false
    failEverySend(socket, (callback) => (resolves ? callback(null) : unresolved(callback)))

    await sendFor(running, 'sacn', 4000)
    resolves = true
    await sendFor(running, 'sacn', RECOVERED_MS)
    resolves = false
    await sendFor(running, 'sacn', 4000)

    expect(running.isSenderEnabled('sacn')).toBe(true)
    expect(pushesOn(RENDERER_RECEIVE.SENDER_NETWORK_ERROR)).toEqual([])
    expect(pushesOn(RENDERER_RECEIVE.SENDER_NETWORK_STATE)).toHaveLength(3)
  })
})

async function runningArtNet(): Promise<{
  controller: SenderLifecycleController
  senders: SenderManager
  socket: FakeUdpSocket
}> {
  const controller = lifecycle()
  const running = controller.getSenderManager()
  await running.enableSender('artnet', 'artnet', {
    sender: 'artnet',
    host: ARTNET_HOST,
    universe: 0,
    port: 6454,
  })
  const socket = fakeSockets.find((s) => s.sends.some((send) => send.address === ARTNET_HOST))!
  return { controller, senders: running, socket }
}

/**
 * dmxnet throws a failed send from its callback, which reaches the process handler. Answers
 * whether the handler took the error, or null when the callback threw nothing.
 */
function failTransmit(
  controller: SenderLifecycleController,
  callback: (err: Error | null) => void,
): boolean | null {
  try {
    callback(netError('EHOSTUNREACH', ARTNET_HOST, 6454))
  } catch (error) {
    return controller.handleUncaughtException(error, () => true)
  }
  return null
}

describe('Art-Net through a failed transmit', () => {
  it('stays on and tells the renderer it recovered once datagrams go out again', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] })
    const { controller, senders: running, socket } = await runningArtNet()

    const failed = socket.sends.find((send) => send.address === ARTNET_HOST)!
    failTransmit(controller, (err) => failed.callback?.(err))
    await sendFor(running, 'artnet', RECOVERED_MS)

    expect(running.isSenderEnabled('artnet')).toBe(true)
    expect(pushesOn(RENDERER_RECEIVE.SENDER_NETWORK_ERROR)).toEqual([])
    expect(pushesOn(RENDERER_RECEIVE.SENDER_NETWORK_STATE)).toEqual([
      { sender: 'artnet', failing: true, error: `send EHOSTUNREACH ${ARTNET_HOST}:6454` },
      { sender: 'artnet', failing: false },
    ])
  })

  it('stays on while transmits fail, then turns itself off with one toast after five seconds', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] })
    jest.advanceTimersByTime(1000)
    const { controller, senders: running, socket } = await runningArtNet()
    failEverySend(socket, (callback) => failTransmit(controller, callback))

    await sendFor(running, 'artnet', 4800)
    expect(running.isSenderEnabled('artnet')).toBe(true)
    expect(pushesOn(RENDERER_RECEIVE.SENDER_NETWORK_ERROR)).toEqual([])

    await sendFor(running, 'artnet', 500)
    await jest.advanceTimersByTimeAsync(500)

    expect(running.isSenderEnabled('artnet')).toBe(false)
    expect(pushesOn(RENDERER_RECEIVE.SENDER_NETWORK_ERROR)).toEqual([
      { sender: 'artnet', error: `send EHOSTUNREACH ${ARTNET_HOST}:6454`, autoDisabled: true },
    ])
  })
})

describe('Art-Net switched back on straight after it turned itself off', () => {
  it('opens its sockets again only once the failed sender has closed its own', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] })
    jest.advanceTimersByTime(1000)
    const { controller, senders: running, socket } = await runningArtNet()
    const failed = [...fakeSockets]
    failEverySend(socket, (callback) => failTransmit(controller, callback))
    await sendFor(running, 'artnet', 5100)

    const enabling = running.enableSender('artnet', 'artnet', {
      sender: 'artnet',
      host: ARTNET_HOST,
      universe: 0,
      port: 6454,
    })
    await jest.advanceTimersByTimeAsync(500)
    await enabling

    const reopened = fakeSockets.slice(failed.length)
    const firstCall = (calls: number[]): number => calls[0] ?? Infinity
    const lastClose = Math.max(...failed.map((s) => firstCall(s.close.mock.invocationCallOrder)))
    const firstOpen = Math.min(
      ...reopened.map((s) =>
        Math.min(
          firstCall(s.bind.mock.invocationCallOrder),
          firstCall(s.send.mock.invocationCallOrder),
        ),
      ),
    )
    expect(pushesOn(RENDERER_RECEIVE.SENDER_NETWORK_ERROR)).toHaveLength(1)
    expect(running.isSenderEnabled('artnet')).toBe(true)
    expect(reopened.length).toBeGreaterThan(0)
    expect(failed.every((s) => s.closed)).toBe(true)
    expect(lastClose).toBeLessThan(firstOpen)
  })
})

describe('Art-Net switched off while its transmits fail', () => {
  it.each([
    ['the user switches it off', (running: SenderManager) => running.disableSender('artnet')],
    ['every sender is switched off', (running: SenderManager) => running.disableAllSenders()],
  ])('takes the failed blackout as a warning when %s', async (_, off) => {
    const { controller, senders: running, socket } = await runningArtNet()
    const answers: Array<boolean | null> = []
    failEverySend(socket, (callback) => answers.push(failTransmit(controller, callback)))
    const logged: LogEntry[] = []
    setLogSink((entry) => logged.push(entry))

    await off(running)

    const naming = logged.filter((entry) => String(entry.data).includes('EHOSTUNREACH'))
    expect(answers.length).toBeGreaterThan(0)
    expect(answers.every((answer) => answer === true)).toBe(true)
    expect(naming.length).toBeGreaterThan(0)
    expect(naming.every((entry) => entry.level === 'warn')).toBe(true)
    expect(pushesOn(RENDERER_RECEIVE.SENDER_NETWORK_ERROR)).toEqual([])
  })
})

describe('Art-Net failing a transmit while it starts', () => {
  it('fails the start with one toast and opens no failing run', async () => {
    const controller = lifecycle()
    const running = controller.getSenderManager()
    const realStart = ArtNetSender.prototype.start
    jest.spyOn(ArtNetSender.prototype, 'start').mockImplementation(async function (
      this: ArtNetSender,
    ): Promise<void> {
      await realStart.call(this)
      const first = fakeSockets.flatMap((s) => s.sends).find((s) => s.address === ARTNET_HOST)!
      failTransmit(controller, (err) => first.callback?.(err))
    })

    await expect(
      running.enableSender('artnet', 'artnet', {
        sender: 'artnet',
        host: ARTNET_HOST,
        universe: 0,
        port: 6454,
      }),
    ).rejects.toThrow('network error during initialization')

    expect(running.isSenderEnabled('artnet')).toBe(false)
    expect(pushesOn(RENDERER_RECEIVE.SENDER_NETWORK_ERROR)).toEqual([
      { sender: 'artnet', error: `send EHOSTUNREACH ${ARTNET_HOST}:6454`, autoDisabled: true },
    ])
    expect(pushesOn(RENDERER_RECEIVE.SENDER_NETWORK_STATE)).toEqual([])
  })
})

describe('the sender manager a controller restart builds', () => {
  it('tells the renderer when its sACN stops reaching the network', async () => {
    const controller = lifecycle()
    await controller.resetSenderForControllerRestart()
    const running = controller.getSenderManager()
    senders = running
    await running.enableSender('sacn', 'sacn', SACN_CONFIG)
    const socket = fakeSockets.findLast((s) => s.bound === 5568)!

    const first = running.send('sacn', { 1: 255 })
    socket.sends[socket.sends.length - 1].callback?.(netError('ENOBUFS', '239.255.0.1', 5568))
    await first

    expect(pushesOn(RENDERER_RECEIVE.SENDER_NETWORK_STATE)).toEqual([
      { sender: 'sacn', failing: true, error: 'send ENOBUFS 239.255.0.1:5568' },
    ])
  })
})

describe('the log through a failing run', () => {
  const logged: LogEntry[] = []
  const linesNaming = (text: string): LogEntry[] =>
    logged.filter((entry) => JSON.stringify([entry.message, String(entry.data)]).includes(text))

  it('names the failure once while every sACN send fails', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] })
    jest.advanceTimersByTime(1000)
    const { senders: running, socket } = await runningSacn()
    logged.length = 0
    setLogSink((entry) => logged.push(entry))
    failEverySend(socket, (callback) => callback(netError('ENOBUFS', '239.255.0.1', 5568)))

    await sendFor(running, 'sacn', 2000)

    expect(linesNaming('ENOBUFS')).toHaveLength(1)
  })

  it('names the failure once while every Art-Net transmit fails', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] })
    jest.advanceTimersByTime(1000)
    const { controller, senders: running, socket } = await runningArtNet()
    logged.length = 0
    setLogSink((entry) => logged.push(entry))
    failEverySend(socket, (callback) => failTransmit(controller, callback))

    await sendFor(running, 'artnet', 2000)

    expect(linesNaming('EHOSTUNREACH')).toHaveLength(1)
  })
})

describe('sACN with sends that fail and get through by turns', () => {
  const logged: LogEntry[] = []
  const linesNaming = (text: string): LogEntry[] =>
    logged.filter((entry) => JSON.stringify([entry.message, String(entry.data)]).includes(text))
  /** Whether each send fails by turns, gets through, or fails. */
  let sends: 'by turns' | 'reachable' | 'unreachable'

  async function alternatingSacn(): Promise<SenderManager> {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] })
    jest.advanceTimersByTime(1000)
    const { senders: running, socket } = await runningSacn()
    logged.length = 0
    setLogSink((entry) => logged.push(entry))
    let failNext = true
    sends = 'by turns'
    failEverySend(socket, (callback) => {
      const fails = sends === 'unreachable' || (sends === 'by turns' && failNext)
      failNext = !failNext
      callback(fails ? netError('ENOBUFS', '239.255.0.1', 5568) : null)
    })
    return running
  }

  it('stays on with one failing run open and one log line', async () => {
    const running = await alternatingSacn()

    await sendFor(running, 'sacn', 8000)

    expect(running.isSenderEnabled('sacn')).toBe(true)
    expect(pushesOn(RENDERER_RECEIVE.SENDER_NETWORK_STATE)).toEqual([
      { sender: 'sacn', failing: true, error: 'send ENOBUFS 239.255.0.1:5568' },
    ])
    expect(pushesOn(RENDERER_RECEIVE.SENDER_NETWORK_ERROR)).toEqual([])
    expect(linesNaming('ENOBUFS')).toHaveLength(1)
    expect(linesNaming('reaching the network again')).toEqual([])
  })

  it('ends the run once frames have got through for the recovery period', async () => {
    const running = await alternatingSacn()
    await sendFor(running, 'sacn', 1000)
    sends = 'reachable'

    await sendFor(running, 'sacn', NETWORK_SENDER_RECOVERY_MS - 200)
    expect(pushesOn(RENDERER_RECEIVE.SENDER_NETWORK_STATE)).toHaveLength(1)

    await sendFor(running, 'sacn', 400)
    expect(pushesOn(RENDERER_RECEIVE.SENDER_NETWORK_STATE)).toEqual([
      { sender: 'sacn', failing: true, error: 'send ENOBUFS 239.255.0.1:5568' },
      { sender: 'sacn', failing: false },
    ])
    expect(linesNaming('reaching the network again')).toHaveLength(1)
  })

  it('turns itself off with one toast five seconds after the last frame got through', async () => {
    const running = await alternatingSacn()
    await sendFor(running, 'sacn', 2000)
    sends = 'unreachable'

    await sendFor(running, 'sacn', 4800)
    expect(running.isSenderEnabled('sacn')).toBe(true)
    expect(pushesOn(RENDERER_RECEIVE.SENDER_NETWORK_STATE)).toHaveLength(1)

    await sendFor(running, 'sacn', 500)
    await jest.advanceTimersByTimeAsync(500)

    expect(running.isSenderEnabled('sacn')).toBe(false)
    expect(pushesOn(RENDERER_RECEIVE.SENDER_NETWORK_ERROR)).toEqual([
      { sender: 'sacn', error: 'send ENOBUFS 239.255.0.1:5568', autoDisabled: true },
    ])
  })
})

describe('sACN switched back on while the one switched off still has a frame out', () => {
  it('keeps the new failing run open when that last frame goes out', async () => {
    const { senders: running, socket: switchedOff } = await runningSacn()
    const outstanding: Array<(err: Error | null) => void> = []
    switchedOff.send.mockImplementation((...args: unknown[]) => {
      const callback = args.find(
        (arg): arg is (err: Error | null) => void => typeof arg === 'function',
      )
      if (callback) outstanding.push(callback)
    })

    const stopping = running.disableAllSenders()
    await running.enableSender('sacn', 'sacn', SACN_CONFIG)
    failEverySend(fakeSockets.findLast((s) => s.bound === 5568)!, (callback) =>
      callback(netError('ENOBUFS', '239.255.0.1', 5568)),
    )
    await running.send('sacn', { 1: 255 })
    for (const callback of outstanding) callback(null)
    await stopping

    expect(outstanding.length).toBeGreaterThan(0)
    expect(pushesOn(RENDERER_RECEIVE.SENDER_NETWORK_STATE)).toEqual([
      { sender: 'sacn', failing: true, error: 'send ENOBUFS 239.255.0.1:5568' },
    ])
  })
})
