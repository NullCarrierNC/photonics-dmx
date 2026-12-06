import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { SacnSender } from '../../senders/SacnSender'

type WireEvent = { kind: 'send'; payload: Record<number, number> } | { kind: 'close' }

/** Every send and close the sacn library is handed, in order. */
const mockWire: WireEvent[] = []

jest.mock('sacn', () => ({
  Sender: jest.fn().mockImplementation(() => ({
    send: (packet: { payload: Record<number, number> }) => {
      mockWire.push({ kind: 'send', payload: { ...packet.payload } })
      return Promise.resolve()
    },
    close: () => {
      mockWire.push({ kind: 'close' })
    },
  })),
}))

const allZeros = (): Record<number, number> =>
  Object.fromEntries(Array.from({ length: 512 }, (_, i) => [i + 1, 0]))

describe('SacnSender stop', () => {
  beforeEach(() => {
    mockWire.length = 0
    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('hands the library a 512-channel zero universe before closing, and nothing after', async () => {
    const sender = new SacnSender({ universe: 1 })
    await sender.start()
    jest.advanceTimersByTime(1000)

    await sender.send({ 1: 255, 2: 128, 512: 64 })
    await jest.advanceTimersByTimeAsync(100)
    await sender.stop()
    await jest.advanceTimersByTimeAsync(1000)

    const closeAt = mockWire.findIndex((event) => event.kind === 'close')
    expect(closeAt).toBeGreaterThan(0)
    expect(mockWire[0]).toEqual({ kind: 'send', payload: { 1: 255, 2: 128, 512: 64 } })
    expect(mockWire[closeAt - 1]).toEqual({ kind: 'send', payload: allZeros() })
    expect(mockWire.slice(closeAt + 1)).toEqual([])
  })
})
