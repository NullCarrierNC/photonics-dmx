import { describe, expect, it } from '@jest/globals'
import { WireOutputDelay } from '../../controllers/WireOutputDelay'

/** Timers on a hand-driven clock. */
function handClock() {
  let nowMs = 0
  let nextId = 1
  const timers = new Map<number, { due: number; run: () => void }>()
  const timing = {
    now: () => nowMs,
    setTimer: (run: () => void, ms: number) => {
      const id = nextId++
      timers.set(id, { due: nowMs + ms, run })
      return id as never
    },
    clearTimer: (handle: ReturnType<typeof setTimeout>) => {
      timers.delete(handle as unknown as number)
    },
  }
  const advanceTo = (ms: number): void => {
    nowMs = ms
    for (const [id, timer] of [...timers]) {
      if (timer.due <= nowMs) {
        timers.delete(id)
        timer.run()
      }
    }
  }
  return { timing, advanceTo }
}

/** A sender that records each universe it is handed, with timers on a hand-driven clock. */
function delayedWire(initialDelayMs: number) {
  let delayMs = initialDelayMs
  const { timing, advanceTo } = handClock()
  const sent: number[] = []
  const wire = new WireOutputDelay(
    {
      send: (_wireId, buffer) => {
        sent.push(buffer[1])
        return Promise.resolve(true)
      },
    },
    timing,
    () => delayMs,
  )
  return {
    wire,
    sent,
    advanceTo,
    setDelay: (ms: number) => {
      delayMs = ms
    },
  }
}

describe('WireOutputDelay', () => {
  it('holds a frame for the delay', () => {
    const { wire, sent, advanceTo } = delayedWire(100)

    void wire.send('sacn', { 1: 10 })
    expect(sent).toEqual([])
    advanceTo(100)

    expect(sent).toEqual([10])
  })

  it('sends at once with no delay and nothing held', () => {
    const { wire, sent } = delayedWire(0)

    void wire.send('sacn', { 1: 10 })

    expect(sent).toEqual([10])
  })

  it('keeps frames in order when the delay drops to 0 with frames still held', () => {
    const { wire, sent, advanceTo, setDelay } = delayedWire(100)

    void wire.send('sacn', { 1: 10 })
    advanceTo(20)
    setDelay(0)
    void wire.send('sacn', { 1: 20 })
    advanceTo(200)

    expect(sent).toEqual([10, 20])
  })

  it('settles a held send as dropped when clear() drops it', async () => {
    const { wire, sent, advanceTo } = delayedWire(100)

    const held = wire.send('sacn', { 1: 10 })
    wire.clear()
    advanceTo(500)

    await expect(held).resolves.toBe('dropped')
    expect(sent).toEqual([])
  })

  it('settles a held send as dropped when emitNow() drops it', async () => {
    const { wire, sent } = delayedWire(100)

    const held = wire.send('sacn', { 1: 10 })
    let immediate: Promise<unknown> = Promise.resolve()
    wire.emitNow(() => {
      immediate = wire.send('sacn', { 1: 0 })
    })

    await expect(held).resolves.toBe('dropped')
    await expect(immediate).resolves.toBe(true)
    expect(sent).toEqual([0])
  })

  it('settles every held send once the delay drops to 0', async () => {
    const { wire, advanceTo, setDelay } = delayedWire(100)

    const first = wire.send('sacn', { 1: 10 })
    advanceTo(20)
    setDelay(0)
    const second = wire.send('sacn', { 1: 20 })
    advanceTo(200)

    await expect(Promise.all([first, second])).resolves.toEqual([true, true])
  })

  describe('with tagged frames', () => {
    function taggedWire(delayMs: number) {
      const { timing, advanceTo } = handClock()
      const sent: Array<[string, number, string]> = []
      const wire = new WireOutputDelay<string>(
        {
          send: (wireId, buffer, tag) => {
            sent.push([wireId, buffer[1], tag])
            return Promise.resolve(true)
          },
        },
        timing,
        () => delayMs,
      )
      return { wire, sent, advanceTo }
    }

    it('hands each frame on with its tag', () => {
      const { wire, sent, advanceTo } = taggedWire(100)

      void wire.send('sacn', { 1: 10 }, 'a')
      advanceTo(100)

      expect(sent).toEqual([['sacn', 10, 'a']])
    })

    it('resends the frame each listed wire was last handed, leaving held frames held', () => {
      const { wire, sent, advanceTo } = taggedWire(100)
      void wire.send('sacn', { 1: 10 }, 'a')
      void wire.send('artnet', { 1: 20 }, 'b')
      advanceTo(100)
      void wire.send('sacn', { 1: 30 }, 'c')
      sent.length = 0

      wire.resendDelivered(['sacn', 'artnet', 'enttecpro'])

      expect(sent).toEqual([
        ['sacn', 10, 'a'],
        ['artnet', 20, 'b'],
      ])
      advanceTo(200)
      expect(sent[2]).toEqual(['sacn', 30, 'c'])
    })

    it('resends a copy of a frame sent straight out', () => {
      const { wire, sent } = taggedWire(0)
      const buffer = { 1: 10 }
      void wire.send('sacn', buffer, 'a')
      buffer[1] = 99
      sent.length = 0

      wire.resendDelivered(['sacn'])

      expect(sent).toEqual([['sacn', 10, 'a']])
    })

    it('forgets the frame of a wire left out of retain', () => {
      const { wire, sent } = taggedWire(0)
      void wire.send('sacn', { 1: 10 }, 'a')
      void wire.send('artnet', { 1: 20 }, 'b')
      sent.length = 0

      wire.retain(new Set(['artnet'] as const))
      wire.resendDelivered(['sacn', 'artnet'])

      expect(sent).toEqual([['artnet', 20, 'b']])
    })
  })
})
