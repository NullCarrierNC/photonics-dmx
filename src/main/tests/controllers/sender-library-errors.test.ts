import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'

jest.mock('electron', () => ({
  app: { getPath: jest.fn(() => '/tmp/photonics-test') },
}))

jest.mock('../../utils/windowUtils', () => ({
  sendToAllWindows: jest.fn(),
  hasBrowserWindows: () => false,
  mainRuntimeBroadcaster: { emit: jest.fn() },
}))

jest.mock('dgram', () => {
  const { FakeUdpSocket } = jest.requireActual<
    typeof import('../../../photonics-dmx/tests/helpers/fakeUdpSocket')
  >('../../../photonics-dmx/tests/helpers/fakeUdpSocket')
  return { Socket: FakeUdpSocket, createSocket: (options: unknown) => new FakeUdpSocket(options) }
})

jest.mock('serialport', () => {
  const actual = jest.requireActual<typeof import('serialport')>('serialport')
  const { openedSerialPorts } = jest.requireActual<
    typeof import('../../../photonics-dmx/tests/helpers/fakeSerialPort')
  >('../../../photonics-dmx/tests/helpers/fakeSerialPort')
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

import { SenderLifecycleController } from '../../controllers/SenderLifecycleController'
import type { ControllerManager } from '../../controllers/ControllerManager'
import { clearSenderErrorTracking } from '../../senderErrorTracking'
import type { SenderManager } from '../../../photonics-dmx/controllers/SenderManager'
import { noopRuntimeBroadcaster } from '../../../photonics-dmx/runtime/broadcaster'
import {
  fakeSockets,
  refusedMulticastInterfaces,
  type FakeUdpSocket,
} from '../../../photonics-dmx/tests/helpers/fakeUdpSocket'
import { fakeNetworkInterfaces } from '../../../photonics-dmx/tests/helpers/fakeNetworkInterfaces'
import {
  disconnect,
  MockBinding,
  openedSerialPorts,
  unplug,
} from '../../../photonics-dmx/tests/helpers/fakeSerialPort'
import { waitFor } from '../../../photonics-dmx/tests/helpers/waitFor'
import { stubbedManager, stubConfig } from './lifecycleStub'
import { OutputPacing } from '../../../photonics-dmx/controllers/outputPacing'

const ENTTEC_PATH = '/dev/tty.usbserial-EN234567'
const ARTNET_HOST = '10.0.0.5'

let senders: SenderManager | null = null

/** A running manager with sACN, Art-Net and an Enttec Pro all sending through real senders. */
async function runningWithThreeSenders(): Promise<{
  manager: ControllerManager
  senders: SenderManager
}> {
  const senderLifecycle = new SenderLifecycleController(
    () => stubConfig(),
    {
      broadcaster: noopRuntimeBroadcaster(),
      hasReceivers: () => true,
    },
    new OutputPacing(),
  )
  senderLifecycle.setSenderErrorTrackingCallback(clearSenderErrorTracking)
  const { manager } = stubbedManager({ senderLifecycle })
  senders = senderLifecycle.getSenderManager()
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
  return { manager, senders }
}

/** Runs `emit` and hands whatever escapes it to the manager, as the process handler does. */
function raise(manager: ControllerManager, emit: () => void): void {
  try {
    emit()
  } catch (error) {
    manager.handleUncaughtException(error)
  }
}

function netError(code: string, syscall: string, address: string, port: number): Error {
  return Object.assign(new Error(`${syscall} ${code} ${address}:${port}`), {
    code,
    errno: -1,
    syscall,
    address,
    port,
  })
}

const sacnSocket = (): FakeUdpSocket => fakeSockets.find((s) => s.bound === 5568)!
const artnetListener = (): FakeUdpSocket => fakeSockets.find((s) => s.listenerCount('message') > 0)!
/** dmxnet opens its broadcast socket straight after its listener. */
const artnetBroadcastSocket = (): FakeUdpSocket =>
  fakeSockets[fakeSockets.indexOf(artnetListener()) + 1]
const artnetUniverseSocket = (): FakeUdpSocket =>
  fakeSockets.find((s) => s.sends.some((send) => send.address === ARTNET_HOST))!

async function expectOnlyDisabled(
  manager: ControllerManager,
  running: SenderManager,
  disabled: string,
): Promise<void> {
  await waitFor(() => !running.isSenderEnabled(disabled))
  expect(manager.getLifecyclePhase()).toBe('running')
  expect(running.getEnabledSenders().sort()).toEqual(
    ['artnet', 'enttecpro', 'sacn'].filter((id) => id !== disabled),
  )
}

beforeEach(() => {
  MockBinding.createPort(ENTTEC_PATH)
})

afterEach(async () => {
  await senders?.disableAllSenders()
  senders = null
  fakeSockets.length = 0
  openedSerialPorts.length = 0
  MockBinding.reset()
  refusedMulticastInterfaces.clear()
  jest.restoreAllMocks()
})

describe('a library error on one sender', () => {
  it('disables sACN alone when its socket cannot bind', async () => {
    const { manager, senders: running } = await runningWithThreeSenders()

    raise(manager, () =>
      sacnSocket().emit('error', netError('EADDRINUSE', 'bind', '0.0.0.0', 5568)),
    )

    await expectOnlyDisabled(manager, running, 'sacn')
  })

  it('disables Art-Net alone when its listener socket fails', async () => {
    const { manager, senders: running } = await runningWithThreeSenders()

    raise(manager, () =>
      artnetListener().emit('error', netError('EADDRINUSE', 'bind', '0.0.0.0', 6454)),
    )

    await expectOnlyDisabled(manager, running, 'artnet')
  })

  it('disables Art-Net alone when its broadcast socket fails', async () => {
    const { manager, senders: running } = await runningWithThreeSenders()

    raise(manager, () =>
      artnetBroadcastSocket().emit('error', netError('ENETDOWN', 'bind', '0.0.0.0', 0)),
    )

    await expectOnlyDisabled(manager, running, 'artnet')
  })

  it('disables Art-Net alone when its universe socket fails', async () => {
    const { manager, senders: running } = await runningWithThreeSenders()

    raise(manager, () =>
      artnetUniverseSocket().emit('error', netError('EADDRNOTAVAIL', 'bind', '0.0.0.0', 0)),
    )

    await expectOnlyDisabled(manager, running, 'artnet')
  })

  it.each(['ENETDOWN', 'EADDRNOTAVAIL', 'EHOSTUNREACH'])(
    'disables Art-Net alone when a transmit fails with %s',
    async (code) => {
      const { manager, senders: running } = await runningWithThreeSenders()
      const transmit = artnetUniverseSocket().sends.find((send) => send.address === ARTNET_HOST)!

      raise(manager, () => transmit.callback?.(netError(code, 'send', ARTNET_HOST, 6454)))

      await expectOnlyDisabled(manager, running, 'artnet')
    },
  )

  it('disables the Enttec Pro alone when its device is unplugged', async () => {
    const { manager, senders: running } = await runningWithThreeSenders()

    unplug(openedSerialPorts[0])

    await expectOnlyDisabled(manager, running, 'enttecpro')
  })

  it('disables the Enttec Pro alone when its port finds the device gone', async () => {
    const { manager, senders: running } = await runningWithThreeSenders()

    disconnect(openedSerialPorts[0])

    await expectOnlyDisabled(manager, running, 'enttecpro')
  })
})

describe('an sACN interface the system refuses for multicast', () => {
  it('leaves sACN off and the other senders running', async () => {
    jest
      .spyOn(jest.requireActual<typeof import('os')>('os'), 'networkInterfaces')
      .mockImplementation(fakeNetworkInterfaces)
    const { manager, senders: running } = await runningWithThreeSenders()
    await running.disableSender('sacn')
    refusedMulticastInterfaces.add('10.0.0.5')

    await expect(
      running.enableSender('sacn', 'sacn', {
        sender: 'sacn',
        universe: 1,
        networkInterface: '10.0.0.5',
      }),
    ).rejects.toThrow("'10.0.0.5'")
    await new Promise((resolve) => setImmediate(resolve))

    await expectOnlyDisabled(manager, running, 'sacn')
  })
})

describe('Art-Net switched back on straight after a transmit failure', () => {
  it('opens its sockets again only once the failed sender has closed its own', async () => {
    const senderLifecycle = new SenderLifecycleController(
      () => stubConfig(),
      {
        broadcaster: noopRuntimeBroadcaster(),
        hasReceivers: () => true,
      },
      new OutputPacing(),
    )
    senderLifecycle.setSenderErrorTrackingCallback(clearSenderErrorTracking)
    const { manager } = stubbedManager({ senderLifecycle })
    const running = senderLifecycle.getSenderManager()
    senders = running
    const enableArtNet = (): Promise<void> =>
      running.enableSender('artnet', 'artnet', {
        sender: 'artnet',
        host: ARTNET_HOST,
        universe: 0,
        port: 6454,
      })
    await enableArtNet()
    const failed = [...fakeSockets]
    const transmit = artnetUniverseSocket().sends.find((send) => send.address === ARTNET_HOST)!

    raise(manager, () => transmit.callback?.(netError('ENETDOWN', 'send', ARTNET_HOST, 6454)))
    await enableArtNet()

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
    expect(running.isSenderEnabled('artnet')).toBe(true)
    expect(reopened.length).toBeGreaterThan(0)
    expect(failed.every((s) => s.closed)).toBe(true)
    expect(lastClose).toBeLessThan(firstOpen)
  })
})
