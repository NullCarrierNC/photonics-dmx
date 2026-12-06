import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'

jest.mock('electron', () => ({
  app: { getPath: jest.fn(() => '/tmp/photonics-test') },
}))

jest.mock('../../utils/windowUtils', () => ({
  sendToAllWindows: jest.fn(),
  hasBrowserWindows: () => false,
  mainRuntimeBroadcaster: { emit: jest.fn() },
}))

const mockSockets = { refused: false }

jest.mock('dgram', () => {
  const { FakeUdpSocket } = jest.requireActual<
    typeof import('../../../photonics-dmx/tests/helpers/fakeUdpSocket')
  >('../../../photonics-dmx/tests/helpers/fakeUdpSocket')
  return {
    Socket: FakeUdpSocket,
    createSocket: (options: unknown) => {
      if (mockSockets.refused) {
        throw Object.assign(new Error('socket EMFILE'), { code: 'EMFILE', syscall: 'socket' })
      }
      return new FakeUdpSocket(options)
    },
  }
})

/** A serialport copy whose ports open on the shared mock binding. */
function mockSerialport(moduleName: string) {
  const actual = jest.requireActual<typeof import('serialport')>(moduleName)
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
}

jest.mock('serialport', () => mockSerialport('serialport'))
// The OpenDMX library bundles its own serialport copy, which is the one it opens ports through.
jest.mock('enttec-open-dmx-usb/node_modules/serialport', () =>
  mockSerialport('enttec-open-dmx-usb/node_modules/serialport'),
)

import { SenderLifecycleController } from '../../controllers/SenderLifecycleController'
import type { ControllerManager } from '../../controllers/ControllerManager'
import { clearSenderErrorTracking } from '../../senderErrorTracking'
import type { SenderManager } from '../../../photonics-dmx/controllers/SenderManager'
import type { SenderConfig } from '../../../photonics-dmx/types'
import { noopRuntimeBroadcaster } from '../../../photonics-dmx/runtime/broadcaster'
import { OutputPacing } from '../../../photonics-dmx/controllers/outputPacing'
import {
  fakeSockets,
  refusedMulticastInterfaces,
} from '../../../photonics-dmx/tests/helpers/fakeUdpSocket'
import { fakeNetworkInterfaces } from '../../../photonics-dmx/tests/helpers/fakeNetworkInterfaces'
import { MockBinding, openedSerialPorts } from '../../../photonics-dmx/tests/helpers/fakeSerialPort'
import { stubbedManager, stubConfig } from './lifecycleStub'
import { sendToAllWindows } from '../../utils/windowUtils'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'

const ENTTEC_PATH = '/dev/tty.usbserial-EN234567'
const OPEN_DMX_PATH = '/dev/tty.usbserial-OD123456'
const LAN_ADDRESS = '10.0.0.5'

type WireSender = 'sacn' | 'artnet' | 'enttecpro' | 'opendmx'

const RUNNING_CONFIG: Record<WireSender, SenderConfig> = {
  sacn: { sender: 'sacn', universe: 1 },
  artnet: { sender: 'artnet', host: LAN_ADDRESS, universe: 0, port: 6454 },
  enttecpro: { sender: 'enttecpro', devicePath: ENTTEC_PATH, dmxSpeed: 40 },
  opendmx: { sender: 'opendmx', devicePath: OPEN_DMX_PATH, dmxSpeed: 40 },
}

const STORED_PREFS = {
  sacnConfig: { universe: 1 },
  artNetConfig: { host: LAN_ADDRESS, universe: 0, net: 0, subnet: 0, port: 6454 },
  enttecProConfig: { port: ENTTEC_PATH, dmxSpeed: 40 },
  openDmxConfig: { port: OPEN_DMX_PATH, dmxSpeed: 40 },
}

let senderLifecycle: SenderLifecycleController | null = null

/**
 * A running manager over a real sender lifecycle reading `prefs`, with `senders` started through
 * real senders on the configs the user turned them on with.
 */
async function running(
  prefs: Record<string, unknown>,
  ...senders: WireSender[]
): Promise<ControllerManager> {
  senderLifecycle = new SenderLifecycleController(
    () => stubConfig(prefs),
    { broadcaster: noopRuntimeBroadcaster(), hasReceivers: () => true },
    new OutputPacing(),
  )
  senderLifecycle.setSenderErrorTrackingCallback(clearSenderErrorTracking)
  const { manager } = stubbedManager({ senderLifecycle })
  const current = senderLifecycle.getSenderManager()
  for (const sender of senders) {
    await current.enableSender(sender, sender, RUNNING_CONFIG[sender])
  }
  jest.mocked(sendToAllWindows).mockClear()
  return manager
}

function currentSenders(): SenderManager {
  return senderLifecycle!.getSenderManager()
}

/** Every sender start failure pushed to the renderer, in order. */
function startFailuresPushed(): unknown[] {
  return jest
    .mocked(sendToAllWindows)
    .mock.calls.filter(([channel]) => channel === RENDERER_RECEIVE.SENDER_START_FAILED)
    .map(([, payload]) => payload)
}

beforeEach(() => {
  MockBinding.createPort(ENTTEC_PATH)
  MockBinding.createPort(OPEN_DMX_PATH)
})

afterEach(async () => {
  mockSockets.refused = false
  await senderLifecycle?.getSenderManager().disableAllSenders()
  senderLifecycle = null
  fakeSockets.length = 0
  openedSerialPorts.length = 0
  MockBinding.reset()
  refusedMulticastInterfaces.clear()
  jest.restoreAllMocks()
})

describe('a sender that does not come back after a controller restart', () => {
  it('tells the renderer why for each USB adapter gone, and nothing for sACN', async () => {
    const manager = await running(STORED_PREFS, 'sacn', 'enttecpro', 'opendmx')
    MockBinding.reset()

    await manager.restartControllers()

    expect(startFailuresPushed()).toEqual([
      { sender: 'enttecpro', error: expect.stringContaining(ENTTEC_PATH) },
      { sender: 'opendmx', error: expect.stringContaining(OPEN_DMX_PATH) },
    ])
    expect(currentSenders().getEnabledSenders()).toEqual(['sacn'])
  })

  it('tells the renderer why sACN stayed off when its interface is refused', async () => {
    jest
      .spyOn(jest.requireActual<typeof import('os')>('os'), 'networkInterfaces')
      .mockImplementation(fakeNetworkInterfaces)
    const manager = await running(
      { ...STORED_PREFS, sacnConfig: { universe: 1, networkInterface: LAN_ADDRESS } },
      'enttecpro',
    )
    await currentSenders().enableSender('sacn', 'sacn', {
      sender: 'sacn',
      universe: 1,
      networkInterface: LAN_ADDRESS,
    })
    refusedMulticastInterfaces.add(LAN_ADDRESS)

    await manager.restartControllers()

    expect(startFailuresPushed()).toEqual([
      { sender: 'sacn', error: expect.stringContaining(`'${LAN_ADDRESS}'`) },
    ])
    expect(currentSenders().getEnabledSenders()).toEqual(['enttecpro'])
  })

  it('tells the renderer why Art-Net stayed off when it cannot open a socket', async () => {
    const manager = await running(STORED_PREFS, 'artnet', 'enttecpro')
    mockSockets.refused = true

    await manager.restartControllers()

    expect(startFailuresPushed()).toEqual([{ sender: 'artnet', error: 'socket EMFILE' }])
    expect(currentSenders().getEnabledSenders()).toEqual(['enttecpro'])
  })

  it('says nothing when every sender comes back', async () => {
    const manager = await running(STORED_PREFS, 'sacn', 'artnet', 'enttecpro', 'opendmx')

    await manager.restartControllers()

    expect(startFailuresPushed()).toEqual([])
    expect(currentSenders().getEnabledSenders().sort()).toEqual([
      'artnet',
      'enttecpro',
      'opendmx',
      'sacn',
    ])
  })

  it.each<[WireSender, Record<string, unknown>, string]>([
    ['sacn', { sacnConfig: { universe: 70000 } }, 'sacnConfig.universe'],
    ['artnet', { artNetConfig: { host: 'http://attacker.example' } }, 'artNetConfig.host'],
    ['enttecpro', { enttecProConfig: { port: '/etc/passwd' } }, 'Device path must be'],
    ['opendmx', { openDmxConfig: { port: '/dev/../etc/hosts' } }, 'Device path must be'],
  ])(
    'tells the renderer why %s stayed off when its stored config is refused',
    async (sender, stored, reason) => {
      const others = (['sacn', 'enttecpro'] as WireSender[]).filter((other) => other !== sender)
      const manager = await running({ ...STORED_PREFS, ...stored }, sender, ...others)

      await manager.restartControllers()

      expect(startFailuresPushed()).toEqual([{ sender, error: expect.stringContaining(reason) }])
      expect(currentSenders().getEnabledSenders().sort()).toEqual(others.sort())
    },
  )

  it.each<[WireSender, Record<string, unknown>, string]>([
    ['artnet', { artNetConfig: { ...STORED_PREFS.artNetConfig, host: '' } }, 'Host is required'],
    ['enttecpro', { enttecProConfig: { dmxSpeed: 40 } }, 'Device path is required'],
    ['opendmx', { openDmxConfig: undefined }, 'Device path is required'],
  ])(
    'tells the renderer why %s stayed off when its stored config names nothing to open',
    async (sender, stored, reason) => {
      const manager = await running({ ...STORED_PREFS, ...stored }, sender, 'sacn')

      await manager.restartControllers()

      expect(startFailuresPushed()).toEqual([{ sender, error: reason }])
      expect(currentSenders().getEnabledSenders()).toEqual(['sacn'])
    },
  )
})
