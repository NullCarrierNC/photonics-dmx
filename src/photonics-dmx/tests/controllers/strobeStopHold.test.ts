import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { FirstFlashHold, StrobeFlashStart, StrobeStopHold } from '../../controllers/strobeStopHold'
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
  it('knows when a flash held for a delay turns dark, from its fade-in and that hold', () => {
    const start = new StrobeFlashStart()
    start.submittedWithFade(fading(255, 10, { waitUntilCondition: 'delay', waitUntilTime: 30 }))

    expect(start.litUntil).toBe(monotonicNowMs() + 40)
  })

  it('counts each repeat of a delay hold and a delay before the flash draws', () => {
    const start = new StrobeFlashStart()
    start.submittedWithFade(
      flash(255, {
        waitForCondition: 'delay',
        waitForTime: 20,
        waitUntilCondition: 'delay',
        waitUntilTime: 30,
        waitUntilConditionCount: 2,
      }),
    )

    expect(start.litUntil).toBe(monotonicNowMs() + 80)
  })

  it.each([
    ['until a beat', { waitUntilCondition: 'beat' as const }],
    ['for no time', {}],
    ['for a delay of 0', { waitUntilCondition: 'delay' as const, waitUntilTime: 0 }],
  ])('does not know when a flash held %s turns dark', (_label, hold) => {
    const start = new StrobeFlashStart()
    start.submittedWithFade(flash(255, { waitUntilCondition: 'delay', waitUntilTime: 30 }))
    start.submittedWithFade(flash(255, hold))

    expect(start.litUntil).toBeNull()
  })

  it('turns dark no sooner than a flash still lit beside it', () => {
    const start = new StrobeFlashStart()
    start.submittedWithFade(fading(255, 200, { waitUntilCondition: 'delay', waitUntilTime: 80 }))
    const darkAt = monotonicNowMs() + 280
    jest.advanceTimersByTime(20)
    start.submittedWithFade(flash(255, { waitUntilCondition: 'delay', waitUntilTime: 30 }))

    expect(start.litUntil).toBe(darkAt)
  })

  it('takes the hold of a flash drawn once the one before it turned dark', () => {
    const start = new StrobeFlashStart()
    start.submittedWithFade(flash(255, { waitUntilCondition: 'delay', waitUntilTime: 30 }))
    jest.advanceTimersByTime(60)
    start.submittedWithFade(flash(255, { waitUntilCondition: 'delay', waitUntilTime: 30 }))

    expect(start.litUntil).toBe(monotonicNowMs() + 30)
  })

  it('does not know when a flash drawn beside one of unknown end turns dark', () => {
    const start = new StrobeFlashStart()
    start.submittedWithFade(flash(255, { waitUntilCondition: 'beat' }))
    jest.advanceTimersByTime(60)
    start.submittedWithFade(flash(255, { waitUntilCondition: 'delay', waitUntilTime: 30 }))

    expect(start.litUntil).toBeNull()
  })

  it('keeps when the flash showing turns dark through a dark submission', () => {
    const start = new StrobeFlashStart()
    start.submittedWithFade(flash(255, { waitUntilCondition: 'delay', waitUntilTime: 30 }))
    const darkAt = monotonicNowMs() + 30
    jest.advanceTimersByTime(30)
    start.submittedWithFade(flash(0, { waitUntilCondition: 'delay', waitUntilTime: 30 }))

    expect(start.litUntil).toBe(darkAt)
  })

  it('keeps when the flash showing turns dark while a lit step waits on a beat, then takes its own', () => {
    const start = new StrobeFlashStart()
    start.submittedWithFade(flash(255, { waitUntilCondition: 'delay', waitUntilTime: 30 }))
    const darkAt = monotonicNowMs() + 30
    start.submittedWithFade(
      flash(255, { waitForCondition: 'beat', waitUntilCondition: 'delay', waitUntilTime: 50 }),
    )
    expect(start.litUntil).toBe(darkAt)

    jest.advanceTimersByTime(20)
    start.event('beat')
    expect(start.litUntil).toBe(monotonicNowMs() + 50)
  })

  it('shows the flash with when it turns dark', () => {
    const start = new StrobeFlashStart()
    expect(start.shown()).toBeNull()

    start.submittedWithFade(fading(255, 10, { waitUntilCondition: 'delay', waitUntilTime: 30 }))

    const now = monotonicNowMs()
    expect(start.shown()).toEqual({ litAt: now, fadeInMs: 10, litUntil: now + 40 })
  })

  it('starts over not knowing when the given flash turns dark', () => {
    const start = new StrobeFlashStart()
    start.submittedWithFade(flash(255, { waitUntilCondition: 'delay', waitUntilTime: 30 }))
    start.resetWithFade(5, 0)

    expect(start.litUntil).toBeNull()
  })

  it('resumes a flash with when it turns dark, and from no flash with nothing shown', () => {
    const start = new StrobeFlashStart()
    start.submittedWithFade(flash(255, { waitForCondition: 'beat' }))

    start.resumeFrom({ litAt: 5, fadeInMs: 10, litUntil: 35 })
    start.event('beat')
    expect(start.shown()).toEqual({ litAt: 5, fadeInMs: 10, litUntil: 35 })

    start.resumeFrom({ litAt: 5, fadeInMs: 0 })
    expect(start.litUntil).toBeNull()

    start.resumeFrom(null)
    expect(start.shown()).toBeNull()
  })
})

describe('FirstFlashHold', () => {
  const lit50 = (): Effect => flash(255, { waitUntilCondition: 'delay', waitUntilTime: 50 })

  beforeEach(() => {
    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('submits a first flash stopped inside it as one step lasting the hold', () => {
    const start = new StrobeFlashStart()
    const hold = new FirstFlashHold(start, new StrobeStopHold())
    const retire = jest.fn()
    const submit = jest.fn<(name: string, effect: Effect) => void>()
    start.submittedWithFade(lit50(), 'strobe-lit')
    jest.advanceTimersByTime(4)

    hold.hold(78, retire, submit)

    expect(retire).toHaveBeenCalledTimes(1)
    expect(submit).toHaveBeenCalledTimes(1)
    const [name, effect] = submit.mock.calls[0]
    expect(name).toBe('strobe-lit')
    expect(effect.transitions).toHaveLength(1)
    expect(effect.transitions[0]).toMatchObject({
      waitForCondition: 'none',
      waitUntilCondition: 'delay',
      waitUntilTime: 74,
    })
    expect(start.litUntil).toBeNull()
  })

  it('reports submitting only while it puts the held flash back', () => {
    const start = new StrobeFlashStart()
    const hold = new FirstFlashHold(start, new StrobeStopHold())
    const seen: boolean[] = []
    start.submittedWithFade(lit50())

    hold.hold(78, jest.fn(), () => seen.push(hold.submitting))

    expect(seen).toEqual([true])
    expect(hold.submitting).toBe(false)
  })

  it('leaves a first flash that already lasts the hold', () => {
    const start = new StrobeFlashStart()
    const hold = new FirstFlashHold(start, new StrobeStopHold())
    const retire = jest.fn()
    start.submittedWithFade(flash(255, { waitUntilCondition: 'delay', waitUntilTime: 110 }))

    hold.hold(78, retire, jest.fn())

    expect(retire).not.toHaveBeenCalled()
  })

  it('leaves a first flash that has turned dark', () => {
    const start = new StrobeFlashStart()
    const hold = new FirstFlashHold(start, new StrobeStopHold())
    const retire = jest.fn()
    start.submittedWithFade(lit50())
    jest.advanceTimersByTime(55)

    hold.hold(78, retire, jest.fn())

    expect(retire).not.toHaveBeenCalled()
  })

  it('leaves a later flash to turn dark on its own', () => {
    const start = new StrobeFlashStart()
    const hold = new FirstFlashHold(start, new StrobeStopHold())
    const retire = jest.fn()
    start.submittedWithFade(lit50())
    jest.advanceTimersByTime(100)
    start.submittedWithFade(lit50())

    hold.hold(78, retire, jest.fn())

    expect(start.isFirst).toBe(false)
    expect(retire).not.toHaveBeenCalled()
  })

  it('calls stopAgain for a first flash drawn while a stop waits', () => {
    const start = new StrobeFlashStart()
    const stopHold = new StrobeStopHold()
    const hold = new FirstFlashHold(start, stopHold)
    const stopAgain = jest.fn()
    stopHold.stopAfter(monotonicNowMs(), 78, jest.fn())
    start.submittedWithFade(lit50())

    hold.drawn(stopAgain)
    hold.drawn(stopAgain)
    expect(stopAgain).not.toHaveBeenCalled()
    jest.advanceTimersByTime(0)

    expect(stopAgain).toHaveBeenCalledTimes(1)
    expect(stopHold.waiting).toBe(false)
  })

  it('calls nothing for a flash drawn with no stop waiting', () => {
    const start = new StrobeFlashStart()
    const hold = new FirstFlashHold(start, new StrobeStopHold())
    const stopAgain = jest.fn()
    start.submittedWithFade(lit50())

    hold.drawn(stopAgain)
    jest.advanceTimersByTime(0)

    expect(stopAgain).not.toHaveBeenCalled()
  })
})
