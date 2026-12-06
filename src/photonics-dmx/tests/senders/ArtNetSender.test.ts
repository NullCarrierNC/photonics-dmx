import { ArtNetSender } from '../../senders/ArtNetSender'

// Shared update spy so tests can assert on the channel payload (must be `mock`-prefixed
// to be referenceable inside the hoisted jest.mock factory). It simulates dmxnet's
// prepChannel bounds check, so a payload using 1-based keys (which include the out-of-range
// channel 512) is rejected here rather than silently passing.
const mockUpdate = jest.fn((channels: Record<number, number>) => {
  for (const key of Object.keys(channels)) {
    const ch = Number(key)
    if (ch < 0 || ch > 511) {
      throw new Error('Channel must be between 0 and 512')
    }
  }
})

// The id of dmxnet's own resend timer, which the sender clears once started.
const mockDmxnetTimer = 4242

// Mock the dmx-ts library
jest.mock('dmx-ts', () => ({
  DMX: jest.fn().mockImplementation(() => ({
    addUniverse: jest.fn().mockResolvedValue({
      update: mockUpdate,
      close: jest.fn(),
    }),
    on: jest.fn(),
    close: jest.fn().mockResolvedValue(undefined),
  })),
  ArtnetDriver: jest.fn().mockImplementation(() => {
    const { EventEmitter } = jest.requireActual<typeof import('events')>('events')
    const socket = () => Object.assign(new EventEmitter(), { close: jest.fn(), send: jest.fn() })
    return {
      init: jest.fn().mockResolvedValue(undefined),
      close: jest.fn().mockResolvedValue(undefined),
      dmxnet: { listener4: socket(), socket: socket() },
      universe: { interval: mockDmxnetTimer, socket: socket() },
    }
  }),
  IUniverseDriver: jest.fn(),
}))

describe('ArtNetSender', () => {
  let artNetSender: ArtNetSender

  beforeEach(() => {
    artNetSender = new ArtNetSender('127.0.0.1', {
      universe: 1,
      net: 0,
      subnet: 0,
      port: 6454,
      base_refresh_interval: 1000,
    })
  })

  afterEach(async () => {
    try {
      await artNetSender.stop()
    } catch {
      // Ignore errors during cleanup
    }
  })

  describe('constructor', () => {
    it('should create an ArtNetSender with default values', () => {
      const sender = new ArtNetSender()
      expect(sender).toBeInstanceOf(ArtNetSender)
    })

    it('should create an ArtNetSender with custom values', () => {
      const sender = new ArtNetSender('192.168.1.100', {
        universe: 2,
        net: 1,
        subnet: 1,
        port: 6455,
        base_refresh_interval: 1000,
      })
      expect(sender).toBeInstanceOf(ArtNetSender)
    })
  })

  describe('send', () => {
    it('reports the error and sends nothing when it was not started', async () => {
      const errors: string[] = []
      artNetSender.onSendError((error) => errors.push(error.message))
      mockUpdate.mockClear()

      await expect(artNetSender.send({ 1: 255 })).resolves.toBe(false)

      expect(errors).toEqual(["ArtNetSender isn't started."])
      expect(mockUpdate).not.toHaveBeenCalled()
    })

    it('says the frame did not reach the wire when it was not started', async () => {
      // The publisher skips a frame identical to the last one it believes the wire holds, so a
      // failure reported as success leaves a static scene stuck on a frame that never arrived.
      await expect(artNetSender.send({ 1: 255 })).resolves.toBe(false)
    })

    it('says the frame reached the wire on a good send', async () => {
      await artNetSender.start()

      await expect(artNetSender.send({ 1: 255 })).resolves.toBe(true)
    })

    it.each([true, false])(
      'answers a held frame once its flush has gone out, which delivered: %s',
      async (delivered) => {
        const throttled = new ArtNetSender('127.0.0.1', {
          universe: 1,
          net: 0,
          subnet: 0,
          port: 6454,
          base_refresh_interval: 1000,
          maxOutputRate: 40,
        })
        await throttled.start()
        await throttled.send({ 1: 1 })
        if (!delivered) {
          mockUpdate.mockImplementationOnce(() => {
            throw new Error('Channel must be between 0 and 512')
          })
        }

        const held = throttled.send({ 1: 2 })
        expect(mockUpdate).not.toHaveBeenCalledWith({ 0: 2 })

        await expect(held).resolves.toBe(delivered)
        expect(mockUpdate).toHaveBeenLastCalledWith({ 0: 2 })
        await throttled.stop()
      },
    )
  })

  describe('stop', () => {
    it('blacks out the full 512-channel universe using 0-based Art-Net keys (does not throw at channel 512)', async () => {
      await artNetSender.start()
      mockUpdate.mockClear()
      await artNetSender.stop()

      expect(mockUpdate).toHaveBeenCalledTimes(1)
      const payload = mockUpdate.mock.calls[0][0] as Record<number, number>
      // DMX channels 1..512 are converted to 0-based Art-Net keys 0..511; a 1-based key of 512
      // would be rejected by the bounds-checking mock.
      expect(Object.keys(payload)).toHaveLength(512)
      expect(payload[0]).toBe(0)
      expect(payload[255]).toBe(0)
      expect(payload[511]).toBe(0)
      expect(payload[512]).toBeUndefined()
    })
  })

  describe('error handling', () => {
    it('should emit error events', (done) => {
      artNetSender.onSendError((error) => {
        expect(error).toBeDefined()
        done()
      })

      // Trigger an error by trying to send without starting
      artNetSender.send({ 1: 255 }).catch(() => {
        // Expected error - this is caught by the send method
      })
    })
  })

  describe('rate limiting', () => {
    it('flushes the last throttled frame on the trailing edge', async () => {
      jest.useFakeTimers()
      try {
        const throttled = new ArtNetSender('127.0.0.1', { universe: 1, maxOutputRate: 40 }) // 25ms interval
        await throttled.start()
        mockUpdate.mockClear()
        jest.advanceTimersByTime(1000) // move the mocked clock off 0 (0 doubles as "never sent")

        await throttled.send({ 1: 10 }) // leading frame goes out immediately
        void throttled.send({ 1: 20 }) // within the interval: withheld, not dropped
        expect(mockUpdate).toHaveBeenCalledTimes(1)
        expect(mockUpdate).toHaveBeenCalledWith({ 0: 10 })

        jest.advanceTimersByTime(30) // past the interval: the trailing flush sends the kept frame
        await Promise.resolve()
        expect(mockUpdate).toHaveBeenCalledWith({ 0: 20 })
      } finally {
        jest.useRealTimers()
      }
    })

    it('stop() drops a pending trailing frame so the blackout is the final frame', async () => {
      jest.useFakeTimers()
      try {
        const throttled = new ArtNetSender('127.0.0.1', { universe: 1, maxOutputRate: 40 })
        await throttled.start()
        mockUpdate.mockClear()
        jest.advanceTimersByTime(1000) // move the mocked clock off 0 (0 doubles as "never sent")

        await throttled.send({ 1: 10 })
        void throttled.send({ 1: 20 }) // withheld
        const stopping = throttled.stop()
        await jest.advanceTimersByTimeAsync(500) // run stop's internal delays + any stray flush timer
        await stopping

        // The withheld cue frame never reaches the wire; the last payload is the blackout.
        expect(mockUpdate).not.toHaveBeenCalledWith({ 0: 20 })
        const lastPayload = mockUpdate.mock.calls[mockUpdate.mock.calls.length - 1][0] as Record<
          number,
          number
        >
        expect(lastPayload[0]).toBe(0)
        expect(lastPayload[511]).toBe(0)
      } finally {
        jest.useRealTimers()
      }
    })
  })

  describe('resending the last frame', () => {
    /** Started at 50 Hz with a 20 ms refresh, the mocked clock moved off 0 ("never sent"). */
    const started = async (): Promise<ArtNetSender> => {
      const sender = new ArtNetSender('127.0.0.1', {
        universe: 1,
        maxOutputRate: 50,
        base_refresh_interval: 20,
      })
      await sender.start()
      jest.advanceTimersByTime(1000)
      mockUpdate.mockClear()
      return sender
    }

    const stopped = async (sender: ArtNetSender): Promise<void> => {
      const stopping = sender.stop()
      await jest.advanceTimersByTimeAsync(500)
      await stopping
    }

    beforeEach(() => {
      jest.useFakeTimers()
    })

    afterEach(() => {
      jest.useRealTimers()
    })

    it("clears dmxnet's own resend timer once started", async () => {
      const clear = jest.spyOn(global, 'clearInterval')
      const sender = await started()
      expect(clear).toHaveBeenCalledWith(mockDmxnetTimer)
      clear.mockRestore()
      await stopped(sender)
    })

    it('resends a held look once per refresh interval', async () => {
      const sender = await started()
      await sender.send({ 1: 10 })
      jest.advanceTimersByTime(40)
      expect(mockUpdate.mock.calls).toEqual([[{ 0: 10 }], [{ 0: 10 }], [{ 0: 10 }]])
      await stopped(sender)
    })

    it('keeps resending a held look after one resend fails', async () => {
      const sender = await started()
      await sender.send({ 1: 10 })
      mockUpdate.mockImplementationOnce(() => {
        throw new Error('send ENETUNREACH 10.0.0.5:6454')
      })
      jest.advanceTimersByTime(20)

      jest.advanceTimersByTime(40)

      expect(mockUpdate.mock.calls).toEqual([[{ 0: 10 }], [{ 0: 10 }], [{ 0: 10 }], [{ 0: 10 }]])
      await stopped(sender)
    })

    it('stays within the output rate while the look changes', async () => {
      const sender = await started()
      for (let frame = 1; frame <= 20; frame++) {
        void sender.send({ 1: frame })
        jest.advanceTimersByTime(10)
      }
      const sent = mockUpdate.mock.calls.map((call) => call[0])
      expect(sent.length).toBeLessThanOrEqual(11)
      sent.slice(1).forEach((payload, i) => expect(payload).not.toEqual(sent[i]))
      await stopped(sender)
    })

    it('stops resending once stopped', async () => {
      const sender = await started()
      await sender.send({ 1: 10 })
      await stopped(sender)
      const count = mockUpdate.mock.calls.length
      jest.advanceTimersByTime(1000)
      expect(mockUpdate).toHaveBeenCalledTimes(count)
    })
  })
})
