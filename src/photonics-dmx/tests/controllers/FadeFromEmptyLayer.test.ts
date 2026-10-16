import { afterEach, describe, expect, it } from '@jest/globals'
import { createSequencerHarness, type SequencerHarness } from '../helpers/sequencerHarness'
import { getEffectSingleColor } from '../../effects/effectSingleColor'
import { EasingType } from '../../easing'
import type { BlendMode, EffectTransition, RGBIO, TrackedLight } from '../../types'

const RED: RGBIO = { red: 255, green: 0, blue: 0, intensity: 255, opacity: 1, blendMode: 'replace' }
const GREEN: RGBIO = { ...RED, red: 0, green: 255 }

let harness: SequencerHarness

afterEach(() => harness.cleanup())

const run = (ms: number): void => {
  for (let elapsed = 0; elapsed < ms; elapsed += 10) harness.advanceBy(10)
}

const setUp = (): TrackedLight[] => {
  harness = createSequencerHarness({ frontCount: 1, backCount: 0 })
  return harness.lightManager.getLights(['front'], 'all')
}

const fadeTo = (lights: TrackedLight[], color: RGBIO, layer: number): EffectTransition[] =>
  getEffectSingleColor({ color, duration: 1000, lights, layer, easing: EasingType.LINEAR })
    .transitions

const halfway = [127, 128]

describe('a linear fade that starts on a layer holding nothing', () => {
  it('reads half its level at 500 ms on a fresh light', () => {
    const lights = setUp()
    harness.sequencer.addEffect('fade', {
      id: 'fade',
      description: 'fade',
      transitions: fadeTo(lights, GREEN, 0),
    })
    run(500)
    const state = harness.getLightState(lights[0].id)
    expect(halfway).toContain(state?.green)
    expect(halfway).toContain(state?.intensity)
  })

  it('reads half its level at 500 ms when it waits before it starts', () => {
    const lights = setUp()
    const [step] = fadeTo(lights, GREEN, 3)
    harness.sequencer.addEffect('fade', {
      id: 'fade',
      description: 'fade',
      transitions: [{ ...step, waitForCondition: 'delay', waitForTime: 100 }],
    })
    run(600)
    expect(halfway).toContain(harness.getLightState(lights[0].id)?.green)
  })

  it('reads half its level at 500 ms over a lit base in replace mode', () => {
    const lights = setUp()
    harness.sequencer.addEffect('base', getEffectSingleColor({ color: RED, duration: 0, lights }))
    run(50)
    harness.sequencer.addEffect('fade', {
      id: 'fade',
      description: 'fade',
      transitions: fadeTo(lights, GREEN, 3),
    })
    run(500)
    expect(halfway).toContain(harness.getLightState(lights[0].id)?.green)
  })

  it.each<BlendMode>(['replace', 'add', 'mix'])(
    'holds the level of a lit base on the first frames of a %s fade over it',
    (blendMode) => {
      const lights = setUp()
      const white: RGBIO = { ...RED, green: 255, blue: 255 }
      harness.sequencer.addEffect(
        'base',
        getEffectSingleColor({ color: white, duration: 0, lights }),
      )
      run(50)
      harness.sequencer.addEffect('fade', {
        id: 'fade',
        description: 'fade',
        transitions: fadeTo(lights, { ...RED, blendMode }, 3),
      })
      for (let frame = 0; frame < 5; frame++) {
        run(10)
        expect(harness.getLightState(lights[0].id)?.intensity).toBeGreaterThan(200)
        expect(harness.getLightState(lights[0].id)?.red).toBe(255)
      }
    },
  )

  it.each<BlendMode>(['replace', 'mix'])(
    'crossfades evenly from a lit base in %s mode',
    (blendMode) => {
      const lights = setUp()
      harness.sequencer.addEffect('base', getEffectSingleColor({ color: RED, duration: 0, lights }))
      run(50)
      harness.sequencer.addEffect('fade', {
        id: 'fade',
        description: 'fade',
        transitions: fadeTo(lights, { ...GREEN, blendMode }, 3),
      })
      run(500)
      const state = harness.getLightState(lights[0].id)
      expect(halfway).toContain(state?.red)
      expect(halfway).toContain(state?.green)
    },
  )

  it('reads half its level at 500 ms after a layer faded out to transparent', () => {
    const lights = setUp()
    const [fadeIn] = fadeTo(lights, GREEN, 3)
    const transparent: RGBIO = { ...RED, red: 0, intensity: 0, opacity: 0 }
    harness.sequencer.addEffect('fade', {
      id: 'fade',
      description: 'fade',
      transitions: [
        { ...fadeIn, transform: { ...fadeIn.transform, color: transparent, duration: 0 } },
        fadeIn,
      ],
    })
    run(510)
    const green = harness.getLightState(lights[0].id)?.green ?? 0
    expect(green).toBeGreaterThan(115)
    expect(green).toBeLessThan(140)
  })
})

describe('a replace fade from opaque to transparent over a lit base', () => {
  const fadeOut = (lights: TrackedLight[], base: RGBIO, layer: RGBIO): void => {
    harness.sequencer.addEffect('base', getEffectSingleColor({ color: base, duration: 0, lights }))
    run(50)
    harness.sequencer.addEffect('flash', {
      id: 'flash',
      description: 'flash',
      transitions: [
        ...getEffectSingleColor({ color: layer, duration: 0, lights, layer: 3 }).transitions,
        ...fadeTo(lights, { ...layer, opacity: 0 }, 3),
      ],
    })
  }

  it('never shows less than the base on any frame', () => {
    const lights = setUp()
    fadeOut(lights, { ...GREEN, intensity: 100 }, RED)
    for (let frame = 0; frame < 110; frame++) {
      run(10)
      expect(harness.getLightState(lights[0].id)?.intensity).toBeGreaterThanOrEqual(100)
    }
    expect(harness.getLightState(lights[0].id)).toMatchObject({ red: 0, green: 255 })
  })

  it('crossfades from the look a part-opacity layer shows, with no dip and no pop', () => {
    const lights = setUp()
    fadeOut(lights, GREEN, { ...RED, opacity: 0.5 })
    run(10)
    expect(harness.getLightState(lights[0].id)).toMatchObject({ red: 128, green: 0 })
    for (let frame = 0; frame < 110; frame++) {
      run(10)
      expect(harness.getLightState(lights[0].id)?.intensity).toBeGreaterThanOrEqual(127)
    }
    expect(harness.getLightState(lights[0].id)).toMatchObject({ red: 0, green: 255 })
  })

  it('crossfades evenly to the base by 500 ms', () => {
    const lights = setUp()
    fadeOut(lights, GREEN, RED)
    run(500)
    const state = harness.getLightState(lights[0].id)
    expect(halfway).toContain(state?.red)
    expect(halfway).toContain(state?.green)
    expect(state?.intensity).toBe(255)
  })

  it('reads half its level at 500 ms over a dark base', () => {
    const lights = setUp()
    fadeOut(lights, { ...GREEN, green: 0, intensity: 0 }, RED)
    run(500)
    expect(halfway).toContain(harness.getLightState(lights[0].id)?.red)
  })

  it('fades back up from the crossfade it has reached when a replace fade in starts part way', () => {
    const lights = setUp()
    fadeOut(lights, GREEN, RED)
    run(500)
    harness.sequencer.addEffect('flash-again', {
      id: 'flash-again',
      description: 'flash again',
      transitions: fadeTo(lights, RED, 3),
    })
    for (let frame = 0; frame < 5; frame++) {
      run(10)
      const state = harness.getLightState(lights[0].id)
      expect(state?.intensity).toBe(255)
      expect(state?.green).toBeGreaterThan(110)
    }
  })
})
