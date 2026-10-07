import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { ipcMain } from 'electron'
import { LIGHT } from '../../../shared/ipcChannels'
import { setupSenderHandlers } from '../../ipc/sender-handlers'
import { validateSenderEnablePayload } from '../../ipc/validation/senderValidation'
import { SacnSender } from '../../../photonics-dmx/senders/SacnSender'
import { fakeNetworkInterfaces } from '../../../photonics-dmx/tests/helpers/fakeNetworkInterfaces'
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

const mockSacnOptions: Array<{ iface?: string }> = []
jest.mock('sacn', () => ({
  Sender: jest.fn().mockImplementation((options: unknown) => {
    mockSacnOptions.push(options as { iface?: string })
    return { send: () => Promise.resolve(), close: () => {} }
  }),
}))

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
    mockSacnOptions.length = 0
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

    expect(mockSacnOptions.at(-1)?.iface).toBe('10.0.0.5')
  })

  it('refuses to start on an address no interface carries', async () => {
    sender = new SacnSender({ universe: 1, networkInterface: '10.0.0.99' })

    await expect(sender.start()).rejects.toThrow("Network interface address '10.0.0.99'")
    expect(mockSacnOptions).toHaveLength(0)
  })

  it('refuses to start on an interface name', async () => {
    sender = new SacnSender({ universe: 1, networkInterface: 'en0' })

    await expect(sender.start()).rejects.toThrow("Network interface address 'en0'")
  })

  it('starts on a loopback address', async () => {
    sender = new SacnSender({ universe: 1, networkInterface: '127.0.0.1' })
    await sender.start()

    expect(mockSacnOptions.at(-1)?.iface).toBe('127.0.0.1')
  })
})
