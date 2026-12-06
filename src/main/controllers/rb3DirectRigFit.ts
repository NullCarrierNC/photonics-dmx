import type { DmxLightManager } from '../../photonics-dmx/controllers/DmxLightManager'
import type { Rb3ErrorPayload } from '../../shared/ipc/eventTypes'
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

/**
 * A warning naming what RB3 direct mode leaves out on the rigs it runs on, or null when it drives
 * every light. A rig under the minimum stays dark. A rig of 5 to 7 lights drives its 4 lowest
 * positions and one of more than 8 its 8 lowest, which are the lights the mapper's 4 and 8 outputs
 * address.
 */
export function rb3DirectModeNotice(
  rigs: ReadonlyArray<{ dmxLightManager: DmxLightManager }>,
): Rb3ErrorPayload | null {
  const warnings: string[] = []
  for (const { dmxLightManager: lights } of rigs) {
    const count = lights.getTotalDmxLightCount()
    const mode = stageKitMapperMode(count)
    const rig = lights.rigLabel ? `rig "${lights.rigLabel}"` : 'the rig'
    if (mode === null) {
      warnings.push(
        `Direct mode leaves ${rig} dark, which has ${count} of the ${STAGEKIT_MIN_RIG_LIGHTS} lights it needs.`,
      )
      continue
    }
    const rowLights = lights.getLights(['front', 'back'], 'all')
    if (rowLights.length <= mode) continue
    const positions = rowLights.slice(0, mode).map((light) => String(light.position))
    warnings.push(
      `Direct mode drives ${mode} of the ${rowLights.length} lights on ${rig}, at positions ${positions.slice(0, -1).join(', ')} and ${positions[positions.length - 1]}.`,
    )
  }
  if (warnings.length === 0) return null
  return { type: 'rig-partly-driven', severity: 'warning', message: warnings.join(' ') }
}
