import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { EventEmitter } from 'node:events'

jest.mock('dgram', () => {
  const { FakeUdpSocket } = jest.requireActual<
    typeof import('../../photonics-dmx/tests/helpers/fakeUdpSocket')
  >('../../photonics-dmx/tests/helpers/fakeUdpSocket')
  return { Socket: FakeUdpSocket, createSocket: (options: unknown) => new FakeUdpSocket(options) }
})

jest.mock('serialport', () => {
  const actual = jest.requireActual<typeof import('serialport')>('serialport')
  const { openedSerialPorts } = jest.requireActual<
    typeof import('../../photonics-dmx/tests/helpers/fakeSerialPort')
  >('../../photonics-dmx/tests/helpers/fakeSerialPort')
  return {
    ...actual,
    SerialPort: class extends actual.SerialPortMock {
      constructor(...args: ConstructorParameters<typeof actual.SerialPortMock>) {
        super(...args)
        openedSerialPorts.push(this)
      }
    },
  }
})

import { DmxPublisher } from '../../photonics-dmx/controllers/DmxPublisher'
import { MasterOutputState } from '../../photonics-dmx/controllers/MasterOutputState'
import { OutputFaultHold } from '../../photonics-dmx/controllers/OutputFaultHold'
import { OutputPacing } from '../../photonics-dmx/controllers/outputPacing'
import { SenderManager } from '../../photonics-dmx/controllers/SenderManager'
import { StrobeStateManager } from '../../photonics-dmx/controllers/StrobeStateManager'
import { noopRuntimeBroadcaster } from '../../photonics-dmx/runtime/broadcaster'
import { ArtNetSender } from '../../photonics-dmx/senders/ArtNetSender'
import { EnttecProSender } from '../../photonics-dmx/senders/EnttecProSender'
import { SacnSender } from '../../photonics-dmx/senders/SacnSender'
import { type FakeUdpSocket, fakeSockets } from '../../photonics-dmx/tests/helpers/fakeUdpSocket'
import { MockBinding, openedSerialPorts } from '../../photonics-dmx/tests/helpers/fakeSerialPort'
import { createMockLightingConfig, rgbLight } from '../../photonics-dmx/tests/helpers/testFixtures'
import { waitFor } from '../../photonics-dmx/tests/helpers/waitFor'
import type { DmxRig, RGBIO } from '../../photonics-dmx/types'
import { RENDERER_RECEIVE } from '../../shared/ipcChannels'
import { createSenderErrorHandler } from '../controllers/senderErrorHandler'
import { PowerAndSession } from '../powerAndSession'

const ENTTEC_PATH = '/dev/tty.usbserial-FAKE0001'
const ARTNET_HOST = '192.0.2.10'

const rig: DmxRig = {
  id: 'rig-1',
  name: 'Rig',
  active: true,
  config: createMockLightingConfig({
    frontLights: [
      rgbLight({ id: 'front-1', channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 } }),
    ],
  }),
}

const LIT: RGBIO = { red: 255, green: 0, blue: 0, intensity: 255, opacity: 1, blendMode: 'replace' }

/** A DMX console buffer, and the front light's channels it puts on the wire. */
const CONSOLE_BUFFER: Record<number, number> = { 1: 10, 4: 77 }
const CONSOLE_FRAME: Record<number, number> = { 1: 10, 2: 0, 3: 0, 4: 77 }

/** Records each blocker the app holds, by id, as Electron's powerSaveBlocker would. */
function fakeBlocker(): {
  start: jest.Mock<(type: 'prevent-app-suspension') => number>
  stop: jest.Mock<(id: number) => void>
  held: () => string[]
} {
  let nextId = 1
  const held = new Map<number, string>()
  return {
    start: jest.fn((type: 'prevent-app-suspension') => {
      const id = nextId++
      held.set(id, type)
      return id
    }),
    stop: jest.fn((id: number) => {
      held.delete(id)
    }),
    held: () => [...held.values()],
  }
}

const WIRE_SENDERS = { sacn: SacnSender, artnet: ArtNetSender, enttecpro: EnttecProSender }
type WireName = keyof typeof WIRE_SENDERS

describe('PowerAndSession', () => {
  let pacing: OutputPacing
  let faultHold: OutputFaultHold
  let master: MasterOutputState
  let senders: SenderManager
  let publisher: DmxPublisher
  let powerMonitor: EventEmitter
  let mainWindow: EventEmitter
  let blocker: ReturnType<typeof fakeBlocker>
  let shutdown: jest.Mock<() => void>
  let sends: Record<WireName, jest.SpiedFunction<SacnSender['send']>>

  /** The universe each wire sender was last handed. */
  const lastFrame = (wire: WireName): Record<number, number> =>
    sends[wire].mock.calls.at(-1)?.[0] ?? {}
  const isZeroUniverse = (frame: Record<number, number>): boolean =>
    Object.keys(frame).length === 512 && Object.values(frame).every((value) => value === 0)
  const isLit = (wire: WireName): boolean => lastFrame(wire)[2] === 255
  const darkOutputs = (): WireName[] =>
    (Object.keys(WIRE_SENDERS) as WireName[]).filter((wire) => isZeroUniverse(lastFrame(wire)))
  /** The front light's channels in the universe `wire` was last handed. */
  const firstChannels = (wire: WireName): Record<number, number | undefined> => {
    const frame = lastFrame(wire)
    return { 1: frame[1], 2: frame[2], 3: frame[3], 4: frame[4] }
  }
  const everyWireFirstChannels = (): Record<WireName, Record<number, number | undefined>> => ({
    sacn: firstChannels('sacn'),
    artnet: firstChannels('artnet'),
    enttecpro: firstChannels('enttecpro'),
  })
  const everyWireShowsConsole = (): boolean =>
    (Object.keys(WIRE_SENDERS) as WireName[]).every(
      (wire) => JSON.stringify(firstChannels(wire)) === JSON.stringify(CONSOLE_FRAME),
    )

  async function enableEveryWire(): Promise<void> {
    await senders.enableSender('sacn', 'sacn', { sender: 'sacn', universe: 1 })
    await senders.enableSender('artnet', 'artnet', {
      sender: 'artnet',
      host: ARTNET_HOST,
      universe: 0,
      port: 6454,
    })
    await senders.enableSender('enttecpro', 'enttecpro', {
      sender: 'enttecpro',
      devicePath: ENTTEC_PATH,
      dmxSpeed: 40,
    })
  }

  /** Long enough for a frame a hold change sends to reach the senders. */
  const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 50))

  async function showLook(): Promise<void> {
    publisher.publish(new Map([['front-1', LIT]]))
    await waitFor(() => isLit('sacn') && isLit('artnet') && isLit('enttecpro'))
    expect(darkOutputs()).toEqual([])
  }

  beforeEach(() => {
    MockBinding.createPort(ENTTEC_PATH)
    sends = {
      sacn: jest.spyOn(SacnSender.prototype, 'send'),
      artnet: jest.spyOn(ArtNetSender.prototype, 'send'),
      enttecpro: jest.spyOn(EnttecProSender.prototype, 'send'),
    }
    pacing = new OutputPacing()
    faultHold = new OutputFaultHold()
    master = new MasterOutputState()
    senders = new SenderManager(
      { broadcaster: noopRuntimeBroadcaster(), hasReceivers: () => false },
      pacing,
    )
    publisher = new DmxPublisher(senders, null, new StrobeStateManager(), {
      faultHold,
      masterOutput: master,
      outputPacing: pacing,
    })
    publisher.updateActiveRigs([rig])
    powerMonitor = new EventEmitter()
    mainWindow = new EventEmitter()
    blocker = fakeBlocker()
    shutdown = jest.fn()
    const app = new EventEmitter()
    new PowerAndSession({
      app,
      powerMonitor,
      powerSaveBlocker: blocker,
      onWireOutputsChanged: (listener) => pacing.onWireRateRecorded(listener),
      hasEnabledWireOutputs: () => senders.getEnabledWireSenders().length > 0,
      pauseSendFailureCounts: () => senders.pauseSendFailureCounts(),
      restartSendFailureCounts: () => senders.restartSendFailureCounts(),
      faultHold,
      shutdown,
    })
    app.emit('browser-window-created', {}, mainWindow)
  })

  afterEach(async () => {
    publisher.shutdown()
    await senders.disableAllSenders()
    fakeSockets.length = 0
    openedSerialPorts.length = 0
    MockBinding.reset()
    jest.restoreAllMocks()
  })

  describe('sleep', () => {
    it('keeps the machine awake while any wire output is on', async () => {
      expect(blocker.held()).toEqual([])

      await senders.enableSender('sacn', 'sacn', { sender: 'sacn', universe: 1 })
      expect(blocker.held()).toEqual(['prevent-app-suspension'])

      await senders.enableSender('enttecpro', 'enttecpro', {
        sender: 'enttecpro',
        devicePath: ENTTEC_PATH,
        dmxSpeed: 40,
      })
      await senders.disableSender('sacn')
      expect(blocker.held()).toEqual(['prevent-app-suspension'])

      await senders.disableSender('enttecpro')
      expect(blocker.held()).toEqual([])
      expect(blocker.start).toHaveBeenCalledTimes(1)
    })

    it('keeps the machine awake again when a wire output comes back on', async () => {
      await senders.enableSender('sacn', 'sacn', { sender: 'sacn', universe: 1 })
      await senders.disableSender('sacn')
      await senders.enableSender('sacn', 'sacn', { sender: 'sacn', universe: 1 })
      expect(blocker.held()).toEqual(['prevent-app-suspension'])

      await senders.disableSender('sacn')
      expect(blocker.held()).toEqual([])
    })

    it('sends every enabled output the zero universe on suspend, leaving the master blackout off', async () => {
      await enableEveryWire()
      await showLook()

      powerMonitor.emit('suspend')

      expect(darkOutputs()).toEqual(['sacn', 'artnet', 'enttecpro'])
      expect(master.isBlackoutActive()).toBe(false)
    })

    it('holds the outputs dark through a new frame while suspended and shows the look on resume', async () => {
      await enableEveryWire()
      await showLook()

      powerMonitor.emit('suspend')
      publisher.publish(new Map([['front-1', LIT]]))
      expect(darkOutputs()).toEqual(['sacn', 'artnet', 'enttecpro'])

      powerMonitor.emit('resume')
      await waitFor(() => isLit('sacn') && isLit('artnet') && isLit('enttecpro'))
      expect(darkOutputs()).toEqual([])
    })

    it('puts the DMX console buffer back on resume while the console holds the output', async () => {
      await enableEveryWire()
      await showLook()
      publisher.setManualBuffer(CONSOLE_BUFFER, { outputs: undefined })
      await waitFor(everyWireShowsConsole)
      expect(firstChannels('sacn')).toEqual(CONSOLE_FRAME)

      powerMonitor.emit('suspend')
      expect(darkOutputs()).toEqual(['sacn', 'artnet', 'enttecpro'])

      powerMonitor.emit('resume')
      await waitFor(everyWireShowsConsole)
      expect(everyWireFirstChannels()).toEqual({
        sacn: CONSOLE_FRAME,
        artnet: CONSOLE_FRAME,
        enttecpro: CONSOLE_FRAME,
      })
    })

    it('keeps the console dark on resume until the master blackout is released', async () => {
      await enableEveryWire()
      await showLook()
      publisher.setManualBuffer(CONSOLE_BUFFER, { outputs: undefined })
      await waitFor(everyWireShowsConsole)

      powerMonitor.emit('suspend')
      master.setBlackout(true)
      powerMonitor.emit('resume')
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(darkOutputs()).toEqual(['sacn', 'artnet', 'enttecpro'])

      master.setBlackout(false)
      await waitFor(everyWireShowsConsole)
      expect(everyWireFirstChannels()).toEqual({
        sacn: CONSOLE_FRAME,
        artnet: CONSOLE_FRAME,
        enttecpro: CONSOLE_FRAME,
      })
    })

    it('keeps the outputs dark on resume while a fault taken during sleep holds them', async () => {
      await enableEveryWire()
      await showLook()

      powerMonitor.emit('suspend')
      faultHold.setHeld(true)
      powerMonitor.emit('resume')
      await settle()

      expect(darkOutputs()).toEqual(['sacn', 'artnet', 'enttecpro'])
    })

    it('keeps a fault hold through a suspend and resume, then shows the look once it lifts', async () => {
      await enableEveryWire()
      await showLook()
      faultHold.setHeld(true)

      powerMonitor.emit('suspend')
      powerMonitor.emit('resume')
      await settle()
      expect(darkOutputs()).toEqual(['sacn', 'artnet', 'enttecpro'])

      faultHold.setHeld(false)
      await waitFor(() => isLit('sacn') && isLit('artnet') && isLit('enttecpro'))
      expect(darkOutputs()).toEqual([])
    })

    it('leaves a fault hold alone on a resume with no suspend', async () => {
      await enableEveryWire()
      await showLook()
      faultHold.setHeld(true)

      powerMonitor.emit('resume')
      await settle()

      expect(darkOutputs()).toEqual(['sacn', 'artnet', 'enttecpro'])
    })
  })

  describe('Windows session end', () => {
    it.each(['query-session-end', 'session-end'])(
      'sends every enabled output the zero universe on %s before the shutdown starts',
      async (event) => {
        await enableEveryWire()
        await showLook()
        let darkAtShutdown: WireName[] = []
        shutdown.mockImplementation(() => {
          darkAtShutdown = darkOutputs()
        })

        mainWindow.emit(event)

        expect(shutdown).toHaveBeenCalledTimes(1)
        expect(darkAtShutdown).toEqual(['sacn', 'artnet', 'enttecpro'])
      },
    )

    it('keeps the outputs dark on a resume after the session ends during sleep', async () => {
      await enableEveryWire()
      await showLook()

      powerMonitor.emit('suspend')
      mainWindow.emit('query-session-end')
      powerMonitor.emit('resume')
      await settle()

      expect(darkOutputs()).toEqual(['sacn', 'artnet', 'enttecpro'])
    })

    it('starts the shutdown once when Windows asks and then ends the session', async () => {
      await enableEveryWire()

      mainWindow.emit('query-session-end')
      mainWindow.emit('session-end')

      expect(shutdown).toHaveBeenCalledTimes(1)
    })
  })
})

describe('PowerAndSession waking with the network down', () => {
  const FAILURE = 'send EADDRNOTAVAIL 239.255.0.1:5568'
  let senders: SenderManager
  let publisher: DmxPublisher
  let powerMonitor: EventEmitter
  let socket: FakeUdpSocket
  let pushed: Array<[string, unknown]>
  let networkUp: boolean
  let failedSends: number
  /** Time the clock counted while the machine slept, on top of the fake timers' clock. */
  let asleepMs: number

  const advance = (ms: number): Promise<void> => jest.advanceTimersByTimeAsync(ms)
  const toasts = (): unknown[] =>
    pushed.filter(([channel]) => channel === RENDERER_RECEIVE.SENDER_NETWORK_ERROR)

  /** Puts the look on sACN, then takes the network away with a failing run open. */
  async function showLookThenLoseNetwork(): Promise<void> {
    publisher.publish(new Map([['front-1', LIT]]))
    await advance(200)
    networkUp = false
    await advance(1000)
    expect(pushed).toEqual([['network-state', { sender: 'sacn', failing: true, error: FAILURE }]])
  }

  /** Sleeps with the clock running on for `sleptMs`, then wakes. */
  async function sleepFor(sleptMs: number): Promise<void> {
    powerMonitor.emit('suspend')
    await advance(50)
    asleepMs += sleptMs
    powerMonitor.emit('resume')
  }

  beforeEach(async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] })
    asleepMs = 0
    const timersNow = performance.now.bind(performance)
    jest.spyOn(performance, 'now').mockImplementation(() => timersNow() + asleepMs)
    const pacing = new OutputPacing()
    const faultHold = new OutputFaultHold()
    senders = new SenderManager(
      { broadcaster: noopRuntimeBroadcaster(), hasReceivers: () => false },
      pacing,
    )
    pushed = []
    senders.onSendError(
      createSenderErrorHandler(
        () => senders,
        (channel, payload) => pushed.push([channel, payload]),
      ),
    )
    senders.onNetworkState((state) => pushed.push(['network-state', state]))
    await senders.enableSender('sacn', 'sacn', { sender: 'sacn', universe: 1 })
    socket = fakeSockets.find((candidate) => candidate.bound === 5568)!
    const deliver = socket.send.getMockImplementation()!
    networkUp = true
    failedSends = 0
    socket.send.mockImplementation((...args: unknown[]) => {
      if (networkUp) return deliver(...args)
      const callback = args.find(
        (arg): arg is (e: Error | null) => void => typeof arg === 'function',
      )
      const error = Object.assign(new Error(FAILURE), { code: 'EADDRNOTAVAIL', syscall: 'send' })
      failedSends++
      if (callback) setImmediate(() => callback(error))
    })
    publisher = new DmxPublisher(senders, null, new StrobeStateManager(), {
      faultHold,
      masterOutput: new MasterOutputState(),
      outputPacing: pacing,
    })
    publisher.updateActiveRigs([rig])
    powerMonitor = new EventEmitter()
    new PowerAndSession({
      app: new EventEmitter(),
      powerMonitor,
      powerSaveBlocker: fakeBlocker(),
      onWireOutputsChanged: (listener) => pacing.onWireRateRecorded(listener),
      hasEnabledWireOutputs: () => senders.getEnabledWireSenders().length > 0,
      pauseSendFailureCounts: () => senders.pauseSendFailureCounts(),
      restartSendFailureCounts: () => senders.restartSendFailureCounts(),
      faultHold,
      shutdown: jest.fn(),
    })
  })

  afterEach(async () => {
    networkUp = true
    publisher.shutdown()
    const disabled = senders.disableAllSenders()
    await advance(1000)
    await disabled
    fakeSockets.length = 0
    jest.restoreAllMocks()
    jest.useRealTimers()
  })

  it('keeps sACN on and sending when the network returns 4 s after the wake', async () => {
    await showLookThenLoseNetwork()
    await sleepFor(2000)
    await advance(4000)

    networkUp = true
    const sentBeforeNetworkBack = socket.sends.length
    await advance(2000)

    expect(senders.isSenderEnabled('sacn')).toBe(true)
    expect(socket.sends.length).toBeGreaterThan(sentBeforeNetworkBack)
    expect(pushed).toEqual([
      ['network-state', { sender: 'sacn', failing: true, error: FAILURE }],
      ['network-state', { sender: 'sacn', failing: false }],
    ])
  })

  it('keeps sACN on at the first failed send after a sleep the clock counted', async () => {
    await showLookThenLoseNetwork()
    await sleepFor(60_000)
    const failedBeforeWake = failedSends

    await advance(200)

    expect(failedSends).toBeGreaterThan(failedBeforeWake)
    expect(senders.isSenderEnabled('sacn')).toBe(true)
    expect(toasts()).toEqual([])
  })

  it('keeps sACN on through a resend that fails after the clock jump and before the resume event', async () => {
    await showLookThenLoseNetwork()
    powerMonitor.emit('suspend')
    await advance(50)
    asleepMs += 60_000
    const failedBeforeResume = failedSends

    await advance(200)
    expect(failedSends).toBeGreaterThan(failedBeforeResume)
    expect(senders.isSenderEnabled('sacn')).toBe(true)

    powerMonitor.emit('resume')
    await advance(4000)

    expect(senders.isSenderEnabled('sacn')).toBe(true)
    expect(toasts()).toEqual([])
  })

  it('announces a run that opens while asleep and counts it from the resume event', async () => {
    publisher.publish(new Map([['front-1', LIT]]))
    await advance(200)
    powerMonitor.emit('suspend')
    networkUp = false
    await advance(1000)
    expect(pushed).toEqual([['network-state', { sender: 'sacn', failing: true, error: FAILURE }]])

    asleepMs += 60_000
    await advance(200)
    powerMonitor.emit('resume')
    await advance(4000)
    expect(senders.isSenderEnabled('sacn')).toBe(true)
    expect(toasts()).toEqual([])

    await advance(2000)

    expect(senders.isSenderEnabled('sacn')).toBe(false)
    expect(toasts()).toHaveLength(1)
  })

  it('turns sACN off with one toast when the network stays down 5 s past the wake', async () => {
    await showLookThenLoseNetwork()
    await sleepFor(60_000)

    await advance(6000)

    expect(senders.isSenderEnabled('sacn')).toBe(false)
    expect(toasts()).toEqual([
      [
        RENDERER_RECEIVE.SENDER_NETWORK_ERROR,
        { sender: 'sacn', error: FAILURE, autoDisabled: true },
      ],
    ])
  })
})
