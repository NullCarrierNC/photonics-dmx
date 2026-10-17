/**
 * The frame loop's housekeeping: clamping a light state back into range, and the reset the
 * controller falls back on when a frame throws.
 *
 * These read and write the controller's maps, so they take them as arguments rather than closing
 * over them.
 */
import { opaqueBlack } from './lightBlending'
import { isBlendMode, type RGBIO } from '../../types'
import type { LightStateManager } from './LightStateManager'
import type { TransitionData } from './LightTransitionController'
import { createLogger } from '../../../shared/logger'
const log = createLogger('LightTransitionController')

/** A channel clamped to 0-`max`, with a value that is not a number read as 0. */
function clampChannel(value: number, max: number): number {
  return Number.isNaN(value) ? 0 : Math.max(0, Math.min(max, value))
}

/**
 * Returns the state with every channel forced back into its valid range and an unrecognised blend
 * mode replaced by `replace`. A pan or tilt that is not a number is dropped, so the head keeps the
 * aim the layers below give it.
 */
export function correctLightState(state: RGBIO): RGBIO {
  // Ensure all required properties exist and are valid
  const corrected = { ...state }

  // Clamp RGB values to valid range (0-255)
  corrected.red = clampChannel(corrected.red ?? 0, 255)
  corrected.green = clampChannel(corrected.green ?? 0, 255)
  corrected.blue = clampChannel(corrected.blue ?? 0, 255)
  corrected.intensity = clampChannel(corrected.intensity ?? 0, 255)
  corrected.opacity = clampChannel(corrected.opacity ?? 1, 1)

  // Ensure blend mode is valid
  if (!isBlendMode(corrected.blendMode)) {
    corrected.blendMode = 'replace'
  }

  // Validate optional pan/tilt values (normalised 0-100 % of fixture range)
  for (const axis of ['pan', 'tilt'] as const) {
    const value = corrected[axis]
    if (value === undefined) continue
    if (Number.isNaN(value)) delete corrected[axis]
    else corrected[axis] = clampChannel(value, 100)
  }

  return corrected
}

/**
 * The 1-based position of a light in the tracked lights array, or 0 when it is not tracked.
 * Used to name a light in a warning the way the rig is laid out.
 */
export function lightPosition(lightStateManager: LightStateManager, lightId: string): number {
  const trackedLightIds = lightStateManager.getTrackedLightIds()
  const index = trackedLightIds.indexOf(lightId)
  return index !== -1 ? index + 1 : 0
}

/** Corrects any layer state that has drifted out of range, in place. */
export function validateAllStates(
  currentLayerStates: Map<string, Map<number, RGBIO>>,
  lightStateManager: LightStateManager,
): void {
  for (const [lightId, layerMap] of currentLayerStates.entries()) {
    for (const [layer, state] of layerMap.entries()) {
      const corrected = correctLightState(state)
      if (JSON.stringify(state) !== JSON.stringify(corrected)) {
        const position = lightPosition(lightStateManager, lightId)
        log.warn(
          `Corrected invalid state for light ${lightId} (position ${position}), layer ${layer}`,
        )
        layerMap.set(layer, corrected)
      }
    }
  }
}

/**
 * Blacks out every tracked light and drops all transition state, for critical error recovery.
 *
 * Says nothing itself. Its one caller runs inside the frame loop and reports the fault once per
 * episode, which is where the account of a reset belongs.
 */
export function emergencyStateReset(
  lightStateManager: LightStateManager,
  transitionsByLight: Map<string, Map<number, TransitionData>>,
  currentLayerStates: Map<string, Map<number, RGBIO>>,
): void {
  // Force all lights to black state first
  const allLightIds = lightStateManager.getTrackedLightIds()
  const blackState = opaqueBlack()

  allLightIds.forEach((lightId) => {
    lightStateManager.setLightState(lightId, blackState)
  })

  // Clear all internal state
  transitionsByLight.clear()
  currentLayerStates.clear()
}
