import { afterEach, describe, expect, it } from '@jest/globals'
import { createSequencerHarness, type SequencerHarness } from '../helpers/sequencerHarness'
import type { Effect, EffectTransition, RGBIO, TrackedLight } from '../../types'

const RED: RGBIO = { red: 255, green: 0, blue: 0, intensity: 255, opacity: 1, blendMode: 'replace' }
const GREEN: RGBIO = { ...RED, red: 0, green: 255 }
const BLUE: RGBIO = { ...RED, red: 0, blue: 255 }

const step = (
  lights: TrackedLight[],
  color: RGBIO,
  timing: Partial<EffectTransition> = {},
): EffectTransition => ({
  lights,
  layer: 1,
  waitForCondition: 'none',
  waitForTime: 0,
  waitUntilCondition: 'none',
  waitUntilTime: 0,
  ...timing,
  transform: { color, easing: 'linear', duration: 0 },
})

const effectOf = (transitions: EffectTransition[]): Effect => ({
  id: 'counted',
  description: 'counted',
  transitions,
})

let harness: SequencerHarness

afterEach(() => harness.cleanup())

const setUp = (): { lights: TrackedLight[]; shown: () => string } => {
  harness = createSequencerHarness({ frontCount: 1, backCount: 0 })
  const lights = harness.lightManager.getLights(['front'], 'all')
  const shown = (): string => {
    const state = harness.getLightState(lights[0].id)
    if (!state || state.intensity === 0) return 'dark'
    if (state.red === 255) return 'red'
    return state.green === 255 ? 'green' : 'blue'
  }
  return { lights, shown }
}

const run = (ms: number): void => {
  for (let elapsed = 0; elapsed < ms; elapsed += 10) harness.advanceBy(10)
}

/** The elapsed time, in 10 ms frames, at which `colour` first shows. */
const firstShown = (shown: () => string, colour: string, limit = 1000): number => {
  for (let elapsed = 10; elapsed <= limit; elapsed += 10) {
    harness.advanceBy(10)
    if (shown() === colour) return elapsed
  }
  return -1
}

describe('wait counts', () => {
  it.each([0, -1])('starts a first step waiting for a beat counted %i with no beat', (count) => {
    const { lights, shown } = setUp()
    harness.sequencer.addEffect(
      'counted',
      effectOf([step(lights, RED, { waitForCondition: 'beat', waitForConditionCount: count })]),
    )
    run(20)
    expect(shown()).toBe('red')
  })

  it.each([0, -1])('starts a later step waiting for a beat counted %i with no beat', (count) => {
    const { lights, shown } = setUp()
    harness.sequencer.addEffect(
      'counted',
      effectOf([
        step(lights, RED, { waitUntilCondition: 'delay', waitUntilTime: 50 }),
        step(lights, GREEN, { waitForCondition: 'beat', waitForConditionCount: count }),
        step(lights, BLUE, { waitUntilCondition: 'delay', waitUntilTime: 1000 }),
      ]),
    )
    run(100)
    expect(shown()).not.toBe('red')
  })

  it.each([0, -1])('ends a hold until a beat counted %i with no beat', (count) => {
    const { lights, shown } = setUp()
    harness.sequencer.addEffect(
      'counted',
      effectOf([
        step(lights, RED, { waitUntilCondition: 'beat', waitUntilConditionCount: count }),
        step(lights, GREEN, { waitUntilCondition: 'delay', waitUntilTime: 1000 }),
      ]),
    )
    run(30)
    expect(shown()).toBe('green')
  })

  it('starts a first step waiting 100 ms counted 3 at 300 ms', () => {
    const { lights, shown } = setUp()
    harness.sequencer.addEffect(
      'counted',
      effectOf([
        step(lights, RED, {
          waitForCondition: 'delay',
          waitForTime: 100,
          waitForConditionCount: 3,
        }),
      ]),
    )
    expect(firstShown(shown, 'red')).toBe(300)
  })

  it('starts a later step waiting 100 ms counted 3 300 ms after the step before it', () => {
    const { lights, shown } = setUp()
    harness.sequencer.addEffect(
      'counted',
      effectOf([
        step(lights, RED),
        step(lights, GREEN, {
          waitForCondition: 'delay',
          waitForTime: 100,
          waitForConditionCount: 3,
          waitUntilCondition: 'delay',
          waitUntilTime: 1000,
        }),
      ]),
    )
    expect(firstShown(shown, 'green')).toBe(300)
  })

  it('holds a step 100 ms counted 3 for 300 ms', () => {
    const { lights, shown } = setUp()
    harness.sequencer.addEffect(
      'counted',
      effectOf([
        step(lights, RED, {
          waitUntilCondition: 'delay',
          waitUntilTime: 100,
          waitUntilConditionCount: 3,
        }),
        step(lights, GREEN, { waitUntilCondition: 'delay', waitUntilTime: 1000 }),
      ]),
    )
    expect(firstShown(shown, 'green')).toBe(300)
  })

  it.each([0, -1])('starts a step at once when its 100 ms wait is counted %i', (count) => {
    const { lights, shown } = setUp()
    harness.sequencer.addEffect(
      'counted',
      effectOf([
        step(lights, RED, {
          waitForCondition: 'delay',
          waitForTime: 100,
          waitForConditionCount: count,
        }),
      ]),
    )
    expect(firstShown(shown, 'red')).toBe(10)
  })

  it('starts a step waiting for a beat counted 2.5 on the third beat', () => {
    const { lights, shown } = setUp()
    harness.sequencer.addEffect(
      'counted',
      effectOf([step(lights, RED, { waitForCondition: 'beat', waitForConditionCount: 2.5 })]),
    )
    run(20)
    harness.sequencer.onBeat()
    harness.sequencer.onBeat()
    run(20)
    expect(shown()).toBe('dark')
    harness.sequencer.onBeat()
    run(20)
    expect(shown()).toBe('red')
  })
})

describe('a counted wait carried over to a resubmission of its effect', () => {
  it('releases a hold until two beats on the second beat across an update', () => {
    const { lights, shown } = setUp()
    const build = (): Effect =>
      effectOf([
        step(lights, RED, { waitUntilCondition: 'beat', waitUntilConditionCount: 2 }),
        step(lights, GREEN, { waitUntilCondition: 'delay', waitUntilTime: 1000 }),
      ])
    harness.sequencer.addEffect('counted', build())
    run(30)
    harness.sequencer.onBeat()
    run(10)
    harness.sequencer.updateEffect('counted', build())
    run(10)
    harness.sequencer.onBeat()
    run(20)
    expect(shown()).toBe('green')
  })

  it('starts a step waiting for two beats on the second beat across an update', () => {
    const { lights, shown } = setUp()
    const build = (): Effect =>
      effectOf([step(lights, RED, { waitForCondition: 'beat', waitForConditionCount: 2 })])
    harness.sequencer.addEffect('counted', build())
    run(30)
    harness.sequencer.onBeat()
    run(10)
    harness.sequencer.updateEffect('counted', build())
    run(10)
    harness.sequencer.onBeat()
    run(20)
    expect(shown()).toBe('red')
  })

  it('keeps the authored count on the running steps as events arrive', () => {
    const { lights } = setUp()
    harness.sequencer.addEffect(
      'counted',
      effectOf([step(lights, RED, { waitUntilCondition: 'beat', waitUntilConditionCount: 3 })]),
    )
    run(30)
    harness.sequencer.onBeat()
    run(10)
    const running = harness.sequencer.getActiveEffectsForLight(lights[0].id).get(1)
    expect(running?.transitions[0].waitUntilConditionCount).toBe(3)
  })
})
