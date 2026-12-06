import { afterEach, describe, expect, it, jest } from '@jest/globals'

jest.mock('dgram', () => {
  const { FakeUdpSocket } = jest.requireActual<typeof import('../helpers/fakeUdpSocket')>(
    '../helpers/fakeUdpSocket',
  )
  return { Socket: FakeUdpSocket, createSocket: (options: unknown) => new FakeUdpSocket(options) }
})

import { ArtNetSender, type ArtNetSenderOptions } from '../../senders/ArtNetSender'
import { fakeSockets } from '../helpers/fakeUdpSocket'

const OPTIONS: ArtNetSenderOptions = {
  universe: 0,
  net: 0,
  subnet: 0,
  port: 6454,
  base_refresh_interval: 1000,
  maxOutputRate: 44,
}

const openSockets = () => fakeSockets.filter((socket) => !socket.closed)
const openListeners = () => openSockets().filter((socket) => socket.listenerCount('message') > 0)

/** Intervals started since the spies went on that nothing has cleared. */
function spyOnIntervals(): () => unknown[] {
  const started = jest.spyOn(globalThis, 'setInterval')
  const cleared = jest.spyOn(globalThis, 'clearInterval')
  return () => {
    const clearedHandles = new Set<unknown>(cleared.mock.calls.map(([handle]) => handle))
    return started.mock.results.map((result) => result.value).filter((h) => !clearedHandles.has(h))
  }
}

afterEach(() => {
  jest.restoreAllMocks()
  fakeSockets.length = 0
})

describe('ArtNetSender with dmxnet', () => {
  it('holds one listener while running and leaves no socket or interval after each stop', async () => {
    const liveIntervals = spyOnIntervals()

    for (let cycle = 0; cycle < 3; cycle++) {
      const sender = new ArtNetSender('10.0.0.5', OPTIONS)
      await sender.start()
      expect(openListeners()).toHaveLength(1)

      await sender.stop()
      expect(openSockets()).toEqual([])
    }

    expect(liveIntervals()).toEqual([])
  })

  it('releases dmxnet when a start fails after building it', async () => {
    const liveIntervals = spyOnIntervals()
    const sender = new ArtNetSender('10.0.0.5', { ...OPTIONS, universe: 16 })

    await expect(sender.start()).rejects.toThrow(/Universe/)

    expect(openSockets()).toEqual([])
    expect(liveIntervals()).toEqual([])
  })
})
