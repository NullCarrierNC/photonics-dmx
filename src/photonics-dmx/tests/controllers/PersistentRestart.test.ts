import { afterEach, describe, expect, it } from '@jest/globals'
import { createSequencerHarness, type SequencerHarness } from '../helpers/sequencerHarness'
import type { Effect, EffectTransition, RGBIO, TrackedLight } from '../../types'

const RED: RGBIO = { red: 255, green: 0, blue: 0, intensity: 255, opacity: 1, blendMode: 'replace' }
const GREEN: RGBIO = { ...RED, red: 0, green: 255 }

const fade = (lights: TrackedLight[], color: RGBIO, duration: number): EffectTransition => ({
  lights,
  layer: 1,
  waitForCondition: 'none',
  waitForTime: 0,
  transform: { color, easing: 'linear', duration },
  waitUntilCondition: 'none',
  waitUntilTime: 0,
})

const effectOf = (transitions: EffectTransition[]): Effect => ({
  id: 'fx',
  description: 'fx',
  transitions,
})

let harness: SequencerHarness

afterEach(() => harness.cleanup())

const run = (ms: number): void => {
  for (let elapsed = 0; elapsed < ms; elapsed += 10) harness.advanceBy(10)
}

describe('a persistent run restarting after its lights finish on different frames', () => {
  it('leaves a light another effect took after it finished', () => {
    harness = createSequencerHarness({ frontCount: 2, backCount: 0 })
    const [a, b] = harness.lightManager.getLights(['front'], 'all')
    harness.sequencer.addEffect('loop', effectOf([fade([a], RED, 50), fade([b], RED, 200)]), true)
    run(100)
    let laterCancelled: boolean | undefined
    harness.sequencer.addEffectUnblockedNameWithCallback(
      'later',
      effectOf([fade([a], GREEN, 2000)]),
      (cancelled) => {
        laterCancelled = cancelled
      },
    )
    run(200)

    expect(harness.sequencer.getActiveEffectsForLight(a.id).get(1)?.name).toBe('later')
    expect(laterCancelled).toBeUndefined()
    expect(harness.sequencer.getActiveEffectsForLight(b.id).get(1)?.name).toBe('loop')
  })

  it('goes on looping on the lights it holds', () => {
    harness = createSequencerHarness({ frontCount: 2, backCount: 0 })
    const [a, b] = harness.lightManager.getLights(['front'], 'all')
    harness.sequencer.addEffect('loop', effectOf([fade([a], RED, 50), fade([b], RED, 200)]), true)
    run(100)
    harness.sequencer.addEffect('later', effectOf([fade([a], GREEN, 5000)]))
    run(1000)

    expect(harness.sequencer.getActiveEffectsForLight(a.id).get(1)?.name).toBe('later')
    expect(harness.sequencer.getActiveEffectsForLight(b.id).get(1)?.name).toBe('loop')
  })
})

describe('a persistent run with a light taken mid-pass', () => {
  const loopOn = (): { a: TrackedLight; b: TrackedLight } => {
    harness = createSequencerHarness({ frontCount: 2, backCount: 0 })
    const [a, b] = harness.lightManager.getLights(['front'], 'all')
    harness.sequencer.addEffect('loop', effectOf([fade([a], RED, 50), fade([b], RED, 200)]), true)
    return { a, b }
  }
  const onLayer1 = (light: TrackedLight): string | undefined =>
    harness.sequencer.getActiveEffectsForLight(light.id).get(1)?.name

  it('goes on looping on the lights it holds', () => {
    const { a, b } = loopOn()
    run(30)
    harness.sequencer.addEffect('later', effectOf([fade([a], GREEN, 5000)]))
    run(1000)

    expect(onLayer1(a)).toBe('later')
    expect(onLayer1(b)).toBe('loop')
  })

  it('goes on looping when a replacing effect takes the light', () => {
    const { a, b } = loopOn()
    run(30)
    harness.sequencer.replaceEffect('later', effectOf([fade([a], GREEN, 5000)]))
    run(1000)

    expect(onLayer1(a)).toBe('later')
    expect(onLayer1(b)).toBe('loop')
  })

  it('restarts the lights that finished when the last running light is taken', () => {
    harness = createSequencerHarness({ frontCount: 2, backCount: 0 })
    const [a, b] = harness.lightManager.getLights(['front'], 'all')
    harness.sequencer.addEffect('loop', effectOf([fade([a], RED, 200), fade([b], RED, 50)]), true)
    run(100)
    let laterCancelled: boolean | undefined
    harness.sequencer.addEffectUnblockedNameWithCallback(
      'later',
      effectOf([fade([a], GREEN, 5000)]),
      (cancelled) => {
        laterCancelled = cancelled
      },
    )
    run(1000)

    expect(onLayer1(a)).toBe('later')
    expect(laterCancelled).toBeUndefined()
    expect(onLayer1(b)).toBe('loop')
  })

  it('takes the light back once the effect that took it ends', () => {
    harness = createSequencerHarness({ frontCount: 2, backCount: 0 })
    const [a, b] = harness.lightManager.getLights(['front'], 'all')
    harness.sequencer.addEffect('loop', effectOf([fade([a], RED, 200), fade([b], RED, 200)]), true)
    run(30)
    harness.sequencer.addEffect('later', effectOf([fade([a], GREEN, 300)]))
    run(1000)

    expect(onLayer1(a)).toBe('loop')
    expect(onLayer1(b)).toBe('loop')
  })

  it('ends a run whose every light is taken', () => {
    harness = createSequencerHarness({ frontCount: 1, backCount: 0 })
    const [a] = harness.lightManager.getLights(['front'], 'all')
    harness.sequencer.addEffect('loop', effectOf([fade([a], RED, 200)]), true)
    run(30)
    harness.sequencer.addEffect('later', effectOf([fade([a], GREEN, 300)]))
    run(1000)

    expect(onLayer1(a)).toBeUndefined()
  })
})
