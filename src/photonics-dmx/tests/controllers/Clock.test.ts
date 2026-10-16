import { beforeEach, afterEach, describe, expect, it, jest } from '@jest/globals'
import { Clock } from '../../controllers/sequencer/Clock'
import { CLOCK_RATE_MS_MAX, CLOCK_RATE_MS_MIN } from '../../../shared/clockRate'
import { setLogSink, resetLogConfiguration, type LogEntry } from '../../../shared/logger'

describe('Clock', () => {
  let clock: Clock

  beforeEach(() => {
    jest.useFakeTimers()
    clock = new Clock()
  })

  afterEach(() => {
    clock.destroy()
    jest.useRealTimers()
  })

  describe('constructor', () => {
    it('should initialize with correct initial state', () => {
      expect(clock.isActive()).toBe(false)
      expect(clock.getCurrentTimeMs()).toBe(0)
      expect(clock.getTickCount()).toBe(0)
    })
  })

  describe('start and stop', () => {
    it('should start and stop correctly', () => {
      clock.start()
      expect(clock.isActive()).toBe(true)

      clock.stop()
      expect(clock.isActive()).toBe(false)
    })

    it('should not start multiple times', () => {
      clock.start()
      clock.start()
      expect(clock.isActive()).toBe(true)
    })

    it('should not stop when not running', () => {
      clock.stop()
      expect(clock.isActive()).toBe(false)
    })
  })

  describe('time tracking', () => {
    it('should track tick count correctly', () => {
      expect(clock.getTickCount()).toBe(0)

      // In test environment, tick count should increment even without real timing
      clock.start()
      expect(clock.getTickCount()).toBe(0) // Still 0 until first update

      clock.stop()
    })

    it('should provide absolute time', () => {
      const absoluteTime = clock.getAbsoluteTimeMs()
      expect(typeof absoluteTime).toBe('number')
      expect(absoluteTime).toBeGreaterThanOrEqual(0)
    })
  })

  describe('destroy', () => {
    it('should clean up resources on destroy', () => {
      clock.start()
      expect(clock.isActive()).toBe(true)

      clock.destroy()
      expect(clock.isActive()).toBe(false)
    })
  })

  describe('cadence', () => {
    // The whole sequencer runs off this tick, so a regression in the tick rate would silently
    // rescale every fade and strobe. These pin the rate under deterministic fake timers.
    it('ticks about once per interval over a span', () => {
      const c = new Clock(10)
      c.start()
      jest.advanceTimersByTime(100)
      // ~10 ticks over 100ms at a 10ms interval (drift correction lands the last tick on the edge).
      expect(c.getTickCount()).toBeGreaterThanOrEqual(9)
      expect(c.getTickCount()).toBeLessThanOrEqual(10)
      c.destroy()
    })

    it('lands its first tick one interval after start', () => {
      const c = new Clock(10)
      c.start()
      jest.advanceTimersByTime(10)
      expect(c.getTickCount()).toBe(1)
      jest.advanceTimersByTime(90)
      expect(c.getTickCount()).toBe(10)
      c.destroy()
    })

    it('ticks proportionally fewer times with a larger interval', () => {
      const fast = new Clock(10)
      const slow = new Clock(25)
      fast.start()
      slow.start()
      jest.advanceTimersByTime(100)
      expect(slow.getTickCount()).toBeLessThan(fast.getTickCount())
      expect(slow.getTickCount()).toBeGreaterThanOrEqual(3)
      expect(slow.getTickCount()).toBeLessThanOrEqual(4)
      fast.destroy()
      slow.destroy()
    })

    it('calls each registered tick callback once per tick', () => {
      const cb = jest.fn()
      const c = new Clock(10)
      c.onTick(cb)
      c.start()
      jest.advanceTimersByTime(50)
      expect(cb.mock.calls.length).toBe(c.getTickCount())
      expect(cb.mock.calls.length).toBeGreaterThanOrEqual(4)
      c.destroy()
    })

    it('still calls every other callback on a tick where one unregisters itself', () => {
      const c = new Clock(10)
      const second = jest.fn()
      const first = jest.fn(() => c.offTick(first))
      c.onTick(first)
      c.onTick(second)
      c.start()
      jest.advanceTimersByTime(50)
      expect(c.getTickCount()).toBeGreaterThanOrEqual(2)
      expect(first).toHaveBeenCalledTimes(1)
      expect(second).toHaveBeenCalledTimes(c.getTickCount())
      c.destroy()
    })

    it('warns once when the tick callbacks overrun the interval', () => {
      // Real timers so performance.now() advances for a real busy-wait (fake timers can freeze it).
      jest.useRealTimers()
      const entries: LogEntry[] = []
      setLogSink((e) => entries.push(e))
      try {
        const c = new Clock(10) // overrun threshold is 20ms
        c.onTick(() => {
          const start = performance.now()
          while (performance.now() - start < 25) {
            // busy-wait past the threshold
          }
        })
        const tick = (): void => (c as unknown as { update(): void }).update()
        const overrunWarns = (): number =>
          entries.filter((e) => e.level === 'warn' && e.message.includes('over the')).length

        tick()
        expect(overrunWarns()).toBe(1)
        // A second overrunning tick in the same episode does not re-warn.
        tick()
        expect(overrunWarns()).toBe(1)
        c.destroy()
      } finally {
        resetLogConfiguration()
      }
    })

    // A stall is the wall clock jumping while no timer fires, which neither real nor fake timers
    // reproduce on their own. Drive the timer queue by hand and move performance.now() separately,
    // then read back the delay the clock asked for on each pass.
    const runStall = (
      stallMs: number,
      intervalMs = 10,
    ): { delays: number[]; entries: LogEntry[] } => {
      jest.useRealTimers()
      let fakeNow = 1000
      const entries: LogEntry[] = []
      setLogSink((e) => entries.push(e))
      const nowSpy = jest.spyOn(performance, 'now').mockImplementation(() => fakeNow)
      const pending: Array<{ fn: () => void; delay: number }> = []
      const timeoutSpy = jest.spyOn(global, 'setTimeout').mockImplementation(((
        fn: () => void,
        delay: number,
      ) => {
        pending.push({ fn, delay })
        return 0 as unknown as NodeJS.Timeout
      }) as never)

      try {
        const c = new Clock(intervalMs)
        c.start()
        fakeNow += stallMs

        const delays: number[] = []
        for (let i = 0; i < 50 && pending.length > 0; i++) {
          const next = pending.shift()!
          delays.push(next.delay)
          next.fn()
        }
        c.destroy()
        return { delays, entries }
      } finally {
        timeoutSpy.mockRestore()
        nowSpy.mockRestore()
        resetLogConfiguration()
      }
    }

    // Some platforms fire timers on a fixed granularity boundary (~15.6ms on Windows) whatever
    // delay was asked for, so every tick lands late and the debt accrues. Advance the fake clock by
    // the floor rather than the requested delay to reproduce that.
    const runWithTimerFloor = (
      floorMs: number,
      fires: number,
      intervalMs = 10,
    ): { entries: LogEntry[]; ticks: number } => {
      jest.useRealTimers()
      let fakeNow = 1000
      const entries: LogEntry[] = []
      setLogSink((e) => entries.push(e))
      const nowSpy = jest.spyOn(performance, 'now').mockImplementation(() => fakeNow)
      const pending: Array<{ fn: () => void; delay: number }> = []
      const timeoutSpy = jest.spyOn(global, 'setTimeout').mockImplementation(((
        fn: () => void,
        delay: number,
      ) => {
        pending.push({ fn, delay })
        return 0 as unknown as NodeJS.Timeout
      }) as never)

      try {
        const c = new Clock(intervalMs)
        c.start()
        for (let i = 0; i < fires && pending.length > 0; i++) {
          const next = pending.shift()!
          fakeNow += Math.max(next.delay, floorMs)
          next.fn()
        }
        const ticks = c.getTickCount()
        c.destroy()
        return { entries, ticks }
      } finally {
        timeoutSpy.mockRestore()
        nowSpy.mockRestore()
        resetLogConfiguration()
      }
    }

    it('reports a coarse timer once instead of warning on every resync', () => {
      // A 10ms interval on a 15.6ms timer accrues ~5.6ms of debt per tick, crossing the resync
      // threshold every few ticks for as long as the clock runs. Each individual gap is small, so
      // this is the platform's resolution rather than a stall and must not read as one.
      const { entries, ticks } = runWithTimerFloor(15.6, 60)
      expect(ticks).toBeGreaterThan(40)
      expect(
        entries.filter((e) => e.level === 'warn' && e.message.includes('resynced')),
      ).toHaveLength(0)
      expect(entries.filter((e) => e.message.includes('Timer resolution is coarser'))).toHaveLength(
        1,
      )
    })

    it('drops the missed ticks after a stall instead of firing one per missed interval', () => {
      const { delays } = runStall(5000)
      // Zero-delay schedules are the back-to-back catch-up run. One tick lands, then the clock is
      // back on its interval.
      expect(delays.filter((d) => d === 0)).toHaveLength(0)
      expect(delays.every((d) => d > 0)).toBe(true)
    })

    it('warns once per stall episode', () => {
      const { entries } = runStall(5000)
      const resyncWarns = entries.filter(
        (e) => e.level === 'warn' && e.message.includes('resynced'),
      )
      expect(resyncWarns).toHaveLength(1)
      expect(resyncWarns[0].message).toContain('dropped')
      // The gap between the last two ticks, not the drift that tripped the resync. Reading the
      // wrong one reports every stall as 0ms, since the tick's own update resets that reference
      // immediately before this runs.
      expect(resyncWarns[0].message).toContain('stalled for 5000ms')
    })

    it('still repays lag smaller than the stall threshold', () => {
      // 30ms behind at a 10ms interval is 3 intervals, under the 5-interval threshold, so it is
      // caught up by shortening the next delay rather than resynced.
      const { delays, entries } = runStall(30)
      expect(delays.some((d) => d < 10)).toBe(true)
      expect(entries.filter((e) => e.message.includes('resynced'))).toHaveLength(0)
    })

    it('falls back to the default interval when given a non-finite one', () => {
      // A NaN interval survives the clamp and leaves setTimeout on its 1ms floor, so the clock would
      // free-run far faster than any configured rate.
      const notANumber = new Clock(NaN)
      const paced = new Clock(10)
      notANumber.start()
      paced.start()
      jest.advanceTimersByTime(200)
      expect(notANumber.getTickCount()).toBeGreaterThan(0)
      expect(notANumber.getTickCount()).toBe(paced.getTickCount())
      notANumber.destroy()
      paced.destroy()
    })

    it('holds the interval to the clock rate window, rounded, and ticks', () => {
      const tooFast = new Clock(0)
      const tooSlow = new Clock(1000)
      expect(tooFast.getIntervalMs()).toBe(CLOCK_RATE_MS_MIN)
      expect(tooSlow.getIntervalMs()).toBe(CLOCK_RATE_MS_MAX)
      expect(new Clock(10.4).getIntervalMs()).toBe(10)
      tooFast.start()
      tooSlow.start()
      jest.advanceTimersByTime(200)
      expect(tooFast.getTickCount()).toBeGreaterThan(0)
      expect(tooSlow.getTickCount()).toBeGreaterThan(0)
      expect(tooFast.getTickCount()).toBeGreaterThan(tooSlow.getTickCount())
      tooFast.destroy()
      tooSlow.destroy()
    })
  })
})
