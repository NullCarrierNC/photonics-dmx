import type { Effect, EffectTransition } from '../../types/effects'
import type { RGBIO, TrackedLight } from '../../types'
import { opaqueShown } from './lightBlending'
import { RESERVED_LAYERS } from './reservedLayers'

/** Over every look and under the strobe and blackout layers. */
export const HAND_OVER_LAYER = RESERVED_LAYERS.handOver.first

/**
 * How long the replaced look takes to fade out. A first step that starts at once fades from the
 * held look and never dips. A first step that waits for an event starts from transparent, and the
 * hand-over covers only this much of the wait and the fade after it.
 */
export const HAND_OVER_FADE_MS = 100

/**
 * Holds `look` on one light, then fades it out over `fadeMs` into whatever has drawn under it by
 * then. Pan and tilt stay with the layers below.
 */
export function handOverEffect(light: TrackedLight, look: RGBIO, fadeMs: number): Effect {
  const held = opaqueShown(look)
  const step = (color: RGBIO, duration: number): EffectTransition => ({
    lights: [light],
    layer: HAND_OVER_LAYER,
    waitForCondition: 'none',
    waitForTime: 0,
    transform: { color, easing: 'linear', duration },
    waitUntilCondition: 'none',
    waitUntilTime: 0,
  })
  return {
    id: `hand-over:${light.id}`,
    description: 'The look a new cue takes the light over from',
    transitions: [step(held, 0), step({ ...held, opacity: 0 }, fadeMs)],
  }
}
