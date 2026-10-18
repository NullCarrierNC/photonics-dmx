import { afterEach, beforeEach, describe, expect, it } from '@jest/globals'
import { createSequencerHarness, type SequencerHarness } from '../helpers/sequencerHarness'
import { getEffectSingleColor } from '../../effects/effectSingleColor'
import type { Effect, RGBIO } from '../../types'

const WHITE: RGBIO = {
  red: 255,
  green: 255,
  blue: 255,
  intensity: 255,
  opacity: 1,
  blendMode: 'replace',
}

describe('Sequencer.onEffectApplied', () => {
  let harness: SequencerHarness
  let applied: Effect[]

  beforeEach(() => {
    harness = createSequencerHarness({ frontCount: 1, backCount: 0 })
    applied = []
  })

  afterEach(() => {
    harness.cleanup()
  })

  const flash = (layer = 5): Effect => ({
    ...getEffectSingleColor({
      color: WHITE,
      duration: 0,
      waitUntil: 'delay',
      untilTime: 500,
      lights: harness.lightManager.getLights(['front'], ['all']),
      layer,
    }),
    source: 'group:strobe',
  })

  it('hears each accepted effect with the cue it came from', () => {
    harness.sequencer.onEffectApplied((effect) => applied.push(effect))

    harness.sequencer.addEffect('flash', flash())

    expect(applied.map((effect) => effect.source)).toEqual(['group:strobe'])
  })

  it('hears nothing of a refused effect', () => {
    harness.sequencer.addEffectUnblockedName('flash', flash())
    harness.sequencer.onEffectApplied((effect) => applied.push(effect))

    expect(harness.sequencer.addEffectUnblockedName('flash', flash())).toBe(false)
    harness.sequencer.addEffect('blackout layer', flash(255))

    expect(applied).toEqual([])
  })

  it('hears nothing once unsubscribed', () => {
    const unsubscribe = harness.sequencer.onEffectApplied((effect) => applied.push(effect))
    unsubscribe()

    harness.sequencer.addEffect('flash', flash())

    expect(applied).toEqual([])
  })
})
