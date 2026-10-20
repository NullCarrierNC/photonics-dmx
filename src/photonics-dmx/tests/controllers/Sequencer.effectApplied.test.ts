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

describe('Sequencer.onSongEvent', () => {
  let harness: SequencerHarness

  beforeEach(() => {
    harness = createSequencerHarness({ frontCount: 1, backCount: 0 })
  })

  afterEach(() => {
    harness.cleanup()
  })

  it('hears each song event after the step waiting on it has started', () => {
    const lights = harness.lightManager.getLights(['front'], ['all'])
    const heard: { condition: string; started: boolean }[] = []
    harness.sequencer.addEffect(
      'flash',
      getEffectSingleColor({ color: WHITE, duration: 0, waitFor: 'keyframe', lights, layer: 5 }),
    )
    harness.sequencer.onSongEvent((condition) =>
      heard.push({
        condition,
        started:
          harness.sequencer.getActiveEffectsForLight(lights[0].id).get(5)?.state !== 'waitingFor',
      }),
    )

    harness.sequencer.onKeyframeNext()
    harness.sequencer.handleSongEvent('led-3')

    expect(heard).toEqual([
      { condition: 'keyframe', started: true },
      { condition: 'keyframe-next', started: true },
      { condition: 'led-3', started: true },
    ])
  })

  it('hears nothing once unsubscribed', () => {
    const heard: string[] = []
    const unsubscribe = harness.sequencer.onSongEvent((condition) => heard.push(condition))
    unsubscribe()

    harness.sequencer.onBeat()

    expect(heard).toEqual([])
  })
})
