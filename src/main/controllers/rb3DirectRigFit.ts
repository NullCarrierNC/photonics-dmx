import type { DmxLightManager } from '../../photonics-dmx/controllers/DmxLightManager'
import {
  STAGEKIT_MIN_RIG_LIGHTS,
  stageKitMapperMode,
} from '../../photonics-dmx/processors/StageKitLightMapper'

/**
 * Why RB3 direct mode cannot run on these rigs, or null when at least one of them has the lights
 * it needs. A rig under the minimum gets no direct-mode output at all.
 */
export function rb3DirectModeRefusal(
  rigs: ReadonlyArray<{ dmxLightManager: DmxLightManager }>,
): string | null {
  const counts = rigs.map(({ dmxLightManager }) => dmxLightManager.getTotalDmxLightCount())
  if (counts.some((count) => stageKitMapperMode(count) !== null)) return null
  const needs = `Direct mode needs a rig with at least ${STAGEKIT_MIN_RIG_LIGHTS} lights`
  const remedy = 'Add lights to the rig or switch RB3 to Cue mode.'
  if (rigs.length === 1 && rigs[0].dmxLightManager.rigLabel) {
    return `${needs}, and rig "${rigs[0].dmxLightManager.rigLabel}" has ${counts[0]}. ${remedy}`
  }
  if (rigs.length > 1) return `${needs}, and no active rig has that many. ${remedy}`
  return `${needs}. ${remedy}`
}
