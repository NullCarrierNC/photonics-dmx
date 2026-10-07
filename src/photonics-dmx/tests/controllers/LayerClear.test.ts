import { afterEach, beforeEach, describe, expect, it } from '@jest/globals'
import { createSequencerHarness, type SequencerHarness } from '../helpers/sequencerHarness'
import type { Effect, RGBIO, TrackedLight } from '../../types'

const RED: RGBIO = { red: 255, green: 0, blue: 0, intensity: 255, opacity: 1, blendMode: 'replace' }

const hold = (lights: TrackedLight[], layer: number, ms: number): Effect => ({
  id: 'hold',
  description: 'hold',
  transitions: [
    {
      lights,
      layer,
      waitForCondition: 'none',
      waitForTime: 0,
      waitUntilCondition: 'delay',
      waitUntilTime: ms,
      transform: { color: RED, easing: 'linear', duration: 0 },
    },
  ],
})

describe('clearing a whole layer', () => {
  let harness: SequencerHarness
  let lights: TrackedLight[]

  beforeEach(() => {
    harness = createSequencerHarness({ frontCount: 1, backCount: 0 })
    lights = harness.lightManager.getLights(['front'], 'all')
  })

  afterEach(() => harness.cleanup())

  const layersRunning = (): number[] =>
    Array.from(harness.sequencer.getActiveEffectsForLight(lights[0].id).keys())

  it('leaves the layer empty and dark with a run of the same name queued on it', () => {
    harness.sequencer.addEffect('x', hold(lights, 3, 1000))
    harness.advanceBy(10)
    harness.sequencer.addEffect('x', hold(lights, 3, 1000))
    harness.advanceBy(10)

    harness.sequencer.removeEffectByLayer(3, true)
    harness.advanceBy(10)
    harness.advanceBy(10)

    expect(layersRunning()).toEqual([])
    expect(harness.getLightState(lights[0].id)?.intensity).toBe(0)
  })

  it('ends a persistent run queued on the layer', () => {
    harness.sequencer.addEffect('x', hold(lights, 3, 50), true)
    harness.advanceBy(10)
    harness.sequencer.addEffect('x', hold(lights, 3, 50), true)
    harness.advanceBy(10)

    harness.sequencer.removeEffectByLayer(3, true)
    for (let tick = 0; tick < 30; tick++) harness.advanceBy(10)

    expect(layersRunning()).toEqual([])
    expect(harness.getLightState(lights[0].id)?.intensity).toBe(0)
  })

  it('tells the waiter of a name the clear leaves with nothing to run', () => {
    const heard: boolean[] = []
    harness.sequencer.addEffectUnblockedNameWithCallback('x', hold(lights, 3, 1000), (cancelled) =>
      heard.push(cancelled),
    )
    harness.advanceBy(10)
    harness.sequencer.addEffect('x', hold(lights, 3, 1000))
    harness.advanceBy(10)

    harness.sequencer.removeEffectByLayer(3, true)

    expect(heard).toEqual([true])
  })
})
