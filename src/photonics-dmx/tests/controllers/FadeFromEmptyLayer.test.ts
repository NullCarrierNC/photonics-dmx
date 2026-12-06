import { afterEach, describe, expect, it } from '@jest/globals'
import { createSequencerHarness, type SequencerHarness } from '../helpers/sequencerHarness'
import { largestFrameJump } from '../helpers/frameJumps'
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

describe('a fade to transparent over a lit base, by start and end blend mode', () => {
  const BASE: RGBIO = { ...GREEN, intensity: 100 }
  const BLACK: RGBIO = { ...RED, red: 0, intensity: 0 }
  // The most a channel moves in one 10 ms frame of a linear 1000 ms fade, with rounding. The first
  // faded frame lands two frames into the fade.
  const linearStep = 3
  const frameTolerance = 2 * linearStep

  type Pair = [BlendMode, number, BlendMode]
  const pairs: Pair[] = [
    ['add', 1, 'replace'],
    ['add', 1, 'mix'],
    ['mix', 0.5, 'replace'],
    ['replace', 1, 'add'],
    ['replace', 0.5, 'add'],
    ['replace', 1, 'replace'],
    ['add', 1, 'add'],
    ['mix', 0.5, 'mix'],
  ]

  const fadeOutFrames = (layer: RGBIO, end: RGBIO): RGBIO[] => {
    const lights = setUp()
    harness.sequencer.addEffect('base', getEffectSingleColor({ color: BASE, duration: 0, lights }))
    run(50)
    harness.sequencer.addEffect('flash', {
      id: 'flash',
      description: 'flash',
      transitions: [
        ...getEffectSingleColor({ color: layer, duration: 0, lights, layer: 3 }).transitions,
        ...fadeTo(lights, end, 3),
      ],
    })
    const frames: RGBIO[] = []
    for (let frame = 0; frame < 111; frame++) {
      run(10)
      frames.push(harness.getLightState(lights[0].id)!)
    }
    return frames
  }

  it.each(pairs)(
    'moves by at most two linear steps per frame and holds the base level from %s at %s to %s',
    (startMode, opacity, endMode) => {
      const layer: RGBIO = { ...RED, opacity, blendMode: startMode }
      const frames = fadeOutFrames(layer, { ...layer, opacity: 0, blendMode: endMode })
      expect(largestFrameJump(frames)).toBeLessThanOrEqual(frameTolerance)
      for (const frame of frames) expect(frame.intensity).toBeGreaterThanOrEqual(BASE.intensity)
      expect(frames.at(-1)).toMatchObject({ red: 0, green: 255, intensity: 100 })
    },
  )

  it.each(pairs)(
    'moves by at most four linear steps per frame to a black transparent from %s at %s to %s',
    (startMode, opacity, endMode) => {
      const layer: RGBIO = { ...RED, opacity, blendMode: startMode }
      const frames = fadeOutFrames(layer, { ...BLACK, opacity: 0, blendMode: endMode })
      // A black end fades the colour and the opacity together, which doubles the early slope.
      expect(largestFrameJump(frames)).toBeLessThanOrEqual(2 * frameTolerance)
      expect(frames.at(-1)).toMatchObject({ red: 0, green: 255, intensity: 100 })
    },
  )
})

describe('a layer fading to transparent over a lit base', () => {
  const BASE: RGBIO = { ...GREEN, green: 100, intensity: 100 }
  const LAYER: RGBIO = { ...RED, intensity: 100 }
  const TRANSPARENT: RGBIO = { ...RED, red: 0, intensity: 0, opacity: 0 }

  /** The light on each 10 ms frame from the layer at rest until the fade lands. */
  const fadeFrames = (layer: RGBIO): RGBIO[] => {
    const lights = setUp()
    harness.sequencer.addEffect('base', getEffectSingleColor({ color: BASE, duration: 0, lights }))
    run(50)
    harness.sequencer.addEffect('flash', {
      id: 'flash',
      description: 'flash',
      transitions: [
        ...getEffectSingleColor({ color: layer, duration: 0, lights, layer: 3 }).transitions,
        ...fadeTo(lights, { ...TRANSPARENT, blendMode: layer.blendMode }, 3),
      ],
    })
    const frames: RGBIO[] = []
    for (let frame = 0; frame < 100; frame++) {
      run(10)
      frames.push(harness.getLightState(lights[0].id)!)
    }
    return frames
  }

  /** How far the per-frame step of any channel strays across the fade, past the first frame. */
  const stepSpread = (frames: RGBIO[]): number => {
    const channels = ['red', 'green', 'blue', 'intensity'] as const
    return Math.max(
      ...channels.map((channel) => {
        const steps = frames.slice(2).map((frame, i) => frame[channel] - frames[i + 1][channel])
        return Math.max(...steps) - Math.min(...steps)
      }),
    )
  }

  it.each<[BlendMode, number]>([
    ['add', 1],
    ['mix', 1],
    ['mix', 0.5],
    ['replace', 1],
    ['replace', 0.5],
  ])('falls in a straight line from %s at opacity %s', (blendMode, opacity) => {
    const frames = fadeFrames({ ...LAYER, blendMode, opacity })

    expect(stepSpread(frames)).toBeLessThanOrEqual(1)
    expect(frames.at(-1)).toMatchObject({ red: 0, green: 100, intensity: 100 })
  })
})

describe('a fade to transparent cut off by a fade in another blend mode', () => {
  const BASE: RGBIO = { ...GREEN, green: 100, intensity: 100 }
  const WHITE: RGBIO = { ...RED, green: 255, blue: 255 }
  const BLUE: RGBIO = { ...RED, red: 0, blue: 255 }
  // The most a channel moves in one 10 ms frame of a linear 1000 ms fade, with rounding.
  const linearStep = 3

  /** The light on each 10 ms frame of the fade out from 30 ms, and 500 ms into the fade in. */
  const cutOffFrames = (fadingOut: BlendMode, fadingIn: BlendMode): RGBIO[] => {
    const lights = setUp()
    harness.sequencer.addEffect('base', getEffectSingleColor({ color: BASE, duration: 0, lights }))
    run(50)
    const layer: RGBIO = { ...WHITE, blendMode: fadingOut }
    harness.sequencer.addEffect('flash', {
      id: 'flash',
      description: 'flash',
      transitions: [
        ...getEffectSingleColor({ color: layer, duration: 0, lights, layer: 3 }).transitions,
        ...fadeTo(lights, { ...layer, red: 0, green: 0, blue: 0, intensity: 0, opacity: 0 }, 3),
      ],
    })
    const frames: RGBIO[] = []
    const sample = (ms: number): void => {
      for (let elapsed = 0; elapsed < ms; elapsed += 10) {
        run(10)
        frames.push(harness.getLightState(lights[0].id)!)
      }
    }
    // The first faded frame lands two frames into the fade, so the frames start once it is going.
    run(30)
    sample(470)
    harness.sequencer.addEffect('next', {
      id: 'next',
      description: 'next',
      transitions: fadeTo(lights, { ...BLUE, blendMode: fadingIn }, 3),
    })
    sample(500)
    return frames
  }

  it.each<[BlendMode, BlendMode]>([
    ['add', 'replace'],
    ['add', 'mix'],
    ['mix', 'replace'],
    ['mix', 'add'],
    ['add', 'add'],
    ['mix', 'mix'],
  ])('moves by at most one linear step per frame from %s to %s', (fadingOut, fadingIn) => {
    expect(largestFrameJump(cutOffFrames(fadingOut, fadingIn))).toBeLessThanOrEqual(linearStep)
  })
})

describe('a fade showing darker than the base, cut off by an add fade', () => {
  const GREY: RGBIO = { ...RED, green: 100, blue: 100, red: 100, intensity: 100 }
  const WHITE: RGBIO = { ...RED, green: 255, blue: 255 }
  const DARK_RED: RGBIO = { ...RED, red: 120, intensity: 120 }
  const CLEAR: RGBIO = { ...RED, red: 0, intensity: 0, opacity: 0 }
  // The most a channel moves in one 10 ms frame of a linear 1000 ms fade, with rounding.
  const linearStep = 3

  /**
   * The light on each 10 ms frame of a layer-3 fade from `from` to `to` over `base`, from 30 ms
   * on, with an add fade to `next` cut in at 500 ms and run until it lands.
   */
  const cutOffFrames = (base: RGBIO, from: RGBIO, to: RGBIO, next: RGBIO): RGBIO[] => {
    const lights = setUp()
    harness.sequencer.addEffect('base', getEffectSingleColor({ color: base, duration: 0, lights }))
    run(50)
    harness.sequencer.addEffect('first', {
      id: 'first',
      description: 'first',
      transitions: [
        ...getEffectSingleColor({ color: from, duration: 0, lights, layer: 3 }).transitions,
        ...fadeTo(lights, to, 3),
      ],
    })
    const frames: RGBIO[] = []
    const sample = (ms: number): void => {
      for (let elapsed = 0; elapsed < ms; elapsed += 10) {
        run(10)
        frames.push(harness.getLightState(lights[0].id)!)
      }
    }
    run(30)
    sample(470)
    harness.sequencer.addEffect('next', {
      id: 'next',
      description: 'next',
      transitions: fadeTo(lights, { ...next, blendMode: 'add' }, 3),
    })
    sample(1000)
    return frames
  }

  const BLUE: RGBIO = { ...RED, red: 0, blue: 255 }
  const GREY_AND_BLUE = { red: 100, green: 100, blue: 255, intensity: 255 }

  it.each<[string, RGBIO, RGBIO, RGBIO, RGBIO, Partial<RGBIO>]>([
    [
      'a mix fade out',
      WHITE,
      { ...DARK_RED, blendMode: 'mix' },
      { ...DARK_RED, ...CLEAR, blendMode: 'mix' },
      GREEN,
      { red: 255, green: 255, blue: 255, intensity: 255 },
    ],
    ['a replace fade in', GREY, { ...CLEAR }, GREEN, BLUE, GREY_AND_BLUE],
    [
      'a mix fade in',
      GREY,
      { ...CLEAR, blendMode: 'mix' },
      { ...GREEN, blendMode: 'mix' },
      BLUE,
      GREY_AND_BLUE,
    ],
  ])(
    'moves by at most one linear step per frame from %s and lands on the add',
    (_name, base, from, to, next, landed) => {
      const frames = cutOffFrames(base, from, to, next)
      expect(largestFrameJump(frames)).toBeLessThanOrEqual(linearStep)
      expect(frames.at(-1)).toMatchObject(landed)
    },
  )
})

describe('a step that waits, then takes the layer of a fade running there', () => {
  const BLUE: RGBIO = { ...RED, red: 0, blue: 255 }
  // The most a channel moves in one 10 ms frame of a linear 1000 ms fade, with rounding.
  const linearStep = 3

  /** The light on each 10 ms frame of a red fade that a waiting blue fade takes over at 200 ms. */
  const takeoverFrames = (wait: 'delay' | 'beat'): RGBIO[] => {
    const lights = setUp()
    const frames: RGBIO[] = []
    const sample = (ms: number): void => {
      for (let elapsed = 0; elapsed < ms; elapsed += 10) {
        run(10)
        frames.push(harness.getLightState(lights[0].id)!)
      }
    }
    harness.sequencer.addEffect('first', {
      id: 'first',
      description: 'first',
      transitions: fadeTo(lights, RED, 3),
    })
    sample(200)
    const [step] = fadeTo(lights, BLUE, 3)
    harness.sequencer.addEffect('next', {
      id: 'next',
      description: 'next',
      transitions: [{ ...step, waitForCondition: wait, waitForTime: wait === 'delay' ? 500 : 0 }],
    })
    sample(500)
    if (wait === 'beat') harness.sequencer.onBeat()
    sample(300)
    return frames
  }

  it.each(['delay', 'beat'] as const)(
    'moves by at most one linear step per frame when it waits on a %s',
    (wait) => {
      expect(largestFrameJump(takeoverFrames(wait))).toBeLessThanOrEqual(linearStep)
    },
  )
})
