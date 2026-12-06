import { describe, expect, it } from '@jest/globals'
import { createSequencerHarness } from '../helpers/sequencerHarness'
import { getEffectSingleColor } from '../../effects/effectSingleColor'
import { HAND_OVER_FADE_MS } from '../../controllers/sequencer/lookHandOver'
import type { RGBIO } from '../../types'

const blue: RGBIO = {
  red: 0,
  green: 0,
  blue: 255,
  intensity: 255,
  opacity: 1,
  blendMode: 'replace',
}
const red: RGBIO = { ...blue, red: 255, blue: 0 }

describe('captureLook', () => {
  it('fades the captured look out over a look that cleared the rig', () => {
    const h = createSequencerHarness({ frontCount: 2, backCount: 2 })
    try {
      const lights = h.lightManager.getLights(['front'], 'all')
      h.sequencer.setEffect(
        'old',
        getEffectSingleColor({ color: blue, duration: 0, lights, layer: 0 }),
      )
      h.advanceBy(20)

      const handOver = h.sequencer.captureLook(lights)
      h.sequencer.setEffect(
        'new',
        getEffectSingleColor({ color: red, duration: 0, lights, layer: 0 }),
      )
      handOver(HAND_OVER_FADE_MS)
      h.advanceBy(10)
      expect(h.getLightState(lights[0].id)?.blue).toBeGreaterThan(200)

      h.advanceBy(HAND_OVER_FADE_MS + 20)
      expect(h.getLightState(lights[0].id)).toMatchObject({ red: 255, blue: 0 })
    } finally {
      h.cleanup()
    }
  })

  it('keeps the light lit through an opening fade longer than the hand-over', () => {
    const h = createSequencerHarness({ frontCount: 2, backCount: 2 })
    try {
      const lights = h.lightManager.getLights(['front'], 'all')
      h.sequencer.setEffect(
        'old',
        getEffectSingleColor({ color: blue, duration: 0, lights, layer: 0 }),
      )
      h.advanceBy(20)

      const handOver = h.sequencer.captureLook(lights)
      h.sequencer.setEffect(
        'new',
        getEffectSingleColor({ color: red, duration: 400, lights, layer: 0 }),
      )
      handOver(HAND_OVER_FADE_MS)
      const levels: number[] = []
      for (let ms = 0; ms < 500; ms += 10) {
        h.advanceBy(10)
        const state = h.getLightState(lights[0].id)
        levels.push((state?.red ?? 0) + (state?.blue ?? 0))
      }
      expect(Math.min(...levels)).toBeGreaterThanOrEqual(250)
      expect(h.getLightState(lights[0].id)).toMatchObject({ red: 255, blue: 0 })
    } finally {
      h.cleanup()
    }
  })
})
