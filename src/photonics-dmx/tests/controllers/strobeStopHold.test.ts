import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { StrobeFlashStart, StrobeStopHold } from '../../controllers/strobeStopHold'
import { monotonicNowMs } from '../../../shared/time'
import type { Effect, EffectTransition } from '../../types'

/** A one-step effect drawing `level` white, its first step waiting as `wait` gives. */
function flash(level: number, wait: Partial<EffectTransition> = {}): Effect {
  return {
    id: 'flash',
    description: '',
    transitions: [
      {
        lights: [],
        layer: 200,
        waitForCondition: 'none',
        waitForTime: 0,
        transform: {
          color: {
            red: level,
            green: level,
            blue: level,
            intensity: level,
            opacity: 1,
            blendMode: 'replace',
          },
          easing: 'linear',
          duration: 0,
        },
        waitUntilCondition: 'none',
        waitUntilTime: 0,
        ...wait,
      },
    ],
  }
}

/** {@link flash} with its first step fading in over `fadeMs`. */
function fading(level: number, fadeMs: number, wait: Partial<EffectTransition> = {}): Effect {
  const effect = flash(level, wait)
  effect.transitions[0].transform.duration = fadeMs
  return effect
}

describe('StrobeStopHold', () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('stops at once when the hold has passed', () => {
    const hold = new StrobeStopHold()
    const stop = jest.fn()
    const startedAt = monotonicNowMs()
    jest.advanceTimersByTime(60)

    hold.stopAfter(startedAt, 55, stop)

    expect(stop).toHaveBeenCalledTimes(1)
  })

  it('stops once the hold has passed since the start', () => {
    const hold = new StrobeStopHold()
    const stop = jest.fn()
    const startedAt = monotonicNowMs()
    jest.advanceTimersByTime(4)

    hold.stopAfter(startedAt, 55, stop)
    jest.advanceTimersByTime(50)
    expect(stop).not.toHaveBeenCalled()
    jest.advanceTimersByTime(1)
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it('leaves a waiting stop to land once', () => {
    const hold = new StrobeStopHold()
    const first = jest.fn()
    const second = jest.fn()
    const startedAt = monotonicNowMs()

    hold.stopAfter(startedAt, 55, first)
    hold.stopAfter(startedAt, 55, second)
    jest.advanceTimersByTime(55)

    expect(first).toHaveBeenCalledTimes(1)
    expect(second).not.toHaveBeenCalled()
  })

  it('drops a cancelled stop', () => {
    const hold = new StrobeStopHold()
    const stop = jest.fn()

    hold.stopAfter(monotonicNowMs(), 55, stop)
    hold.cancel()
    jest.advanceTimersByTime(100)

    expect(stop).not.toHaveBeenCalled()
  })

  it('holds once more for a flash that began while the stop waited', () => {
    const hold = new StrobeStopHold()
    const stop = jest.fn()
    const startedAt = monotonicNowMs()
    let litAt: number | null = null

    hold.stopAfterFlash(
      () => (litAt ?? startedAt) + 55,
      () => litAt,
      stop,
    )
    jest.advanceTimersByTime(40)
    litAt = monotonicNowMs()
    jest.advanceTimersByTime(15)
    expect(stop).not.toHaveBeenCalled()
    jest.advanceTimersByTime(40)
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it('holds again only once', () => {
    const hold = new StrobeStopHold()
    const stop = jest.fn()
    const startedAt = monotonicNowMs()
    let litAt: number | null = null

    hold.stopAfterFlash(
      () => (litAt ?? startedAt) + 55,
      () => litAt,
      stop,
    )
    jest.advanceTimersByTime(40)
    litAt = monotonicNowMs()
    jest.advanceTimersByTime(50)
    litAt = monotonicNowMs()
    jest.advanceTimersByTime(5)

    expect(stop).toHaveBeenCalledTimes(1)
  })
})

describe('StrobeFlashStart', () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('starts each flash from its latest lit submission', () => {
    const start = new StrobeFlashStart()
    start.submittedWithFade(flash(255))
    jest.advanceTimersByTime(30)
    const later = monotonicNowMs()
    start.submittedWithFade(flash(255))

    expect(start.startedAt).toBe(later)
  })

  it('keeps the flash start through a dark submission', () => {
    const start = new StrobeFlashStart()
    start.submittedWithFade(flash(255))
    const lit = monotonicNowMs()
    jest.advanceTimersByTime(30)
    start.submittedWithFade(flash(0))

    expect(start.startedAt).toBe(lit)
  })

  it('has no flash start while only dark submissions came', () => {
    const start = new StrobeFlashStart()
    start.submittedWithFade(flash(0))

    expect(start.startedAt).toBeNull()
  })

  it('starts a flash waiting on a delay once the delay has passed', () => {
    const start = new StrobeFlashStart()
    start.submittedWithFade(flash(255, { waitForCondition: 'delay', waitForTime: 40 }))

    expect(start.startedAt).toBe(monotonicNowMs() + 40)
  })

  it('starts a flash waiting on beats on the last beat it waits for', () => {
    const start = new StrobeFlashStart()
    start.submittedWithFade(flash(255))
    const earlier = monotonicNowMs()
    start.submittedWithFade(flash(255, { waitForCondition: 'beat', waitForConditionCount: 2 }))
    jest.advanceTimersByTime(20)
    start.event('beat')
    expect(start.startedAt).toBe(earlier)

    jest.advanceTimersByTime(20)
    start.event('beat')
    expect(start.startedAt).toBe(monotonicNowMs())
  })

  it('starts a flash waiting on a keyframe on that keyframe alone', () => {
    const start = new StrobeFlashStart()
    start.submittedWithFade(flash(255, { waitForCondition: 'keyframe-next' }))
    jest.advanceTimersByTime(20)
    start.event('beat')
    start.event('keyframe')
    expect(start.startedAt).toBeNull()

    jest.advanceTimersByTime(20)
    start.event('keyframe-next')
    expect(start.startedAt).toBe(monotonicNowMs())
  })

  it('keeps the fade of the flash showing while a lit step waits on a beat', () => {
    const start = new StrobeFlashStart()
    start.submittedWithFade(fading(255, 200))
    start.submittedWithFade(flash(255, { waitForCondition: 'beat' }))

    expect(start.fadeInMs()).toBe(200)
  })

  it('holds the level time of a fading flash through a flash drawn beside it', () => {
    const start = new StrobeFlashStart()
    start.submittedWithFade(fading(255, 200))
    jest.advanceTimersByTime(4)
    start.submittedWithFade(flash(255))

    expect(start.startedAt).toBe(monotonicNowMs())
    expect(start.fadeInMs()).toBe(196)
  })

  it('takes the fade of a waiting lit step once it draws', () => {
    const start = new StrobeFlashStart()
    start.submittedWithFade(flash(255))
    start.submittedWithFade(fading(255, 120, { waitForCondition: 'beat' }))
    jest.advanceTimersByTime(20)
    start.event('beat')

    expect(start.startedAt).toBe(monotonicNowMs())
    expect(start.fadeInMs()).toBe(120)
  })

  it('starts over from the given flash start with no step waiting', () => {
    const start = new StrobeFlashStart()
    start.submittedWithFade(flash(255, { waitForCondition: 'beat' }))
    start.resetWithFade(5, 0)
    start.event('beat')

    expect(start.startedAt).toBe(5)
  })
})
