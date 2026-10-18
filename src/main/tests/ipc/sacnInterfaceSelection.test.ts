import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { ipcMain } from 'electron'
import { LIGHT } from '../../../shared/ipcChannels'
import { setupSenderHandlers } from '../../ipc/sender-handlers'
import { validateSenderEnablePayload } from '../../ipc/validation/senderValidation'
import { SacnSender } from '../../../photonics-dmx/senders/SacnSender'
import { fakeNetworkInterfaces } from '../../../photonics-dmx/tests/helpers/fakeNetworkInterfaces'
import { fakeSockets } from '../../../photonics-dmx/tests/helpers/fakeUdpSocket'
import { calledFromRenderer } from '../helpers/rendererEvent'

type Handler = (...args: unknown[]) => unknown
const mockHandlers = new Map<string, Handler>()
jest.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: Handler) =>
      mockHandlers.set(channel, calledFromRenderer(handler)),
    on: () => {},
  },
}))
jest.mock('../../utils/windowUtils', () => ({ sendToAllWindows: jest.fn() }))

jest.mock('dgram', () => {
  const { FakeUdpSocket } = jest.requireActual<
    typeof import('../../../photonics-dmx/tests/helpers/fakeUdpSocket')
  >('../../../photonics-dmx/tests/helpers/fakeUdpSocket')
  return { Socket: FakeUdpSocket, createSocket: (options: unknown) => new FakeUdpSocket(options) }
})

/** The interface the one sACN socket sends multicast from. */
function multicastInterface(): unknown {
  expect(fakeSockets).toHaveLength(1)
  return fakeSockets[0].setMulticastInterface.mock.calls.at(-1)?.[0]
}

async function offeredInterfaces(): Promise<Array<{ name: string; value: string }>> {
  // The picker reads no controller state.
  setupSenderHandlers(ipcMain, {} as never)
  const listed = (await mockHandlers.get(LIGHT.GET_NETWORK_INTERFACES)!({})) as {
    interfaces: Array<{ name: string; value: string }>
  }
  return listed.interfaces
}

describe('sACN network interface selection', () => {
  let sender: SacnSender | undefined

  beforeEach(() => {
    jest
      .spyOn(jest.requireActual<typeof import('os')>('os'), 'networkInterfaces')
      .mockImplementation(fakeNetworkInterfaces)
  })

  afterEach(async () => {
    await sender?.stop().catch(() => {})
    sender = undefined
    fakeSockets.length = 0
    jest.restoreAllMocks()
  })

  it('offers each external IPv4 address, labelled with its interface', async () => {
    expect(await offeredInterfaces()).toEqual([
      { name: 'en0: 10.0.0.5', value: '10.0.0.5', family: 'IPv4' },
    ])
  })

  it('starts sACN on the address the picker offers', async () => {
    const picked = (await offeredInterfaces())[0]!.value
    const enable = validateSenderEnablePayload({
      sender: 'sacn',
      universe: 1,
      networkInterface: picked,
    })
    if (!enable.ok || enable.value.sender !== 'sacn') {
      throw new Error('the picked interface was refused')
    }

    sender = new SacnSender(enable.value)
    await sender.start()

    expect(multicastInterface()).toBe('10.0.0.5')
  })

  it('refuses to start on an address no interface carries', async () => {
    sender = new SacnSender({ universe: 1, networkInterface: '10.0.0.99' })

    await expect(sender.start()).rejects.toThrow("Network interface address '10.0.0.99'")
    expect(fakeSockets).toHaveLength(0)
  })

  it('starts on the IPv4 address of a named interface', async () => {
    sender = new SacnSender({ universe: 1, networkInterface: 'en0' })
    await sender.start()

    expect(multicastInterface()).toBe('10.0.0.5')
  })

  it.each(['en9', 'constructor'])(
    'refuses to start on an interface name %p this machine does not have',
    async (name) => {
      sender = new SacnSender({ universe: 1, networkInterface: name })

      await expect(sender.start()).rejects.toThrow(`Network interface '${name}' not found`)
      expect(fakeSockets).toHaveLength(0)
    },
  )

  it('starts on a loopback address', async () => {
    sender = new SacnSender({ universe: 1, networkInterface: '127.0.0.1' })
    await sender.start()

    expect(multicastInterface()).toBe('127.0.0.1')
  })
})
