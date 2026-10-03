import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { ArtNetSender } from '../../senders/ArtNetSender'
import { validateSenderEnablePayload } from '../../../main/ipc/validation/senderValidation'

type FakeSocket = { sends: Buffer[] }
const mockSockets: FakeSocket[] = []

jest.mock('dgram', () => {
  const { EventEmitter } = jest.requireActual<typeof import('events')>('events')
  return {
    createSocket: () => {
      const socket = Object.assign(new EventEmitter(), {
        sends: [] as Buffer[],
        bind: (...args: unknown[]) => {
          const done = args.find((arg) => typeof arg === 'function') as (() => void) | undefined
          done?.()
          return socket
        },
        setBroadcast: () => {},
        send: (packet: Buffer) => {
          socket.sends.push(packet)
        },
        close: () => {},
      })
      mockSockets.push(socket)
      return socket
    },
  }
})

jest.mock('os', () => ({
  ...jest.requireActual<typeof import('os')>('os'),
  networkInterfaces: () => ({}),
}))

/** The Sub-Net and Universe byte, then the Net byte, of the last ArtDmx packet sent. */
function lastPortAddress(): { subuni: number; net: number } | undefined {
  const packet = mockSockets
    .flatMap((socket) => socket.sends)
    .filter(
      (sent) => sent.subarray(0, 8).toString() === 'Art-Net\0' && sent.readUInt16LE(8) === 0x5000,
    )
    .at(-1)
  return packet && { subuni: packet[14], net: packet[15] }
}

describe('Art-Net settings reaching dmxnet', () => {
  let sender: ArtNetSender | undefined

  beforeEach(() => {
    jest.useFakeTimers()
  })

  afterEach(async () => {
    const stopping = sender?.stop().catch(() => {})
    await jest.advanceTimersByTimeAsync(1000)
    await stopping
    sender = undefined
    mockSockets.length = 0
    jest.clearAllTimers()
    jest.useRealTimers()
  })

  it.each([
    { host: '10.0.0.5', net: 127, subnet: 15, universe: 15, port: 65535 },
    { host: '10.0.0.255', net: 0, subnet: 0, universe: 0, port: 1 },
    { host: '10.0.0.5', universe: 16 },
    { host: '10.0.0.5', subnet: 16 },
    { host: '10.0.0.5', net: 128 },
    { host: 'artnet-node.local' },
    { host: 'fe80::1' },
  ])('starts dmxnet on every config the enable payload accepts: %p', async (payload) => {
    const validated = validateSenderEnablePayload({ sender: 'artnet', ...payload })
    if (!validated.ok || validated.value.sender !== 'artnet') {
      return
    }
    const config = validated.value
    sender = new ArtNetSender(config.host, config)

    await sender.start()

    expect(lastPortAddress()).toEqual({
      subuni: ((config.subnet ?? 0) << 4) | (config.universe ?? 0),
      net: config.net ?? 0,
    })
  })
})
