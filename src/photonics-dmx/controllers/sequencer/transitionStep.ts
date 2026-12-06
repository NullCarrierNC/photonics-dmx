/**
 * One transition sampled at one instant: where its colour has reached, and whether it is done.
 */
import type { BlendMode, RGBIO } from '../../types'
import { getEasingValue, interpolate, interpolateFloat } from './lightBlending'
import { correctLightState } from './transitionHealth'
import type { TransitionData } from './LightTransitionController'

export type TransitionStep = {
  /** The interpolated layer colour, already corrected back into range. */
  state: RGBIO
  /** Whether the transition has reached its end and can be dropped. */
  complete: boolean
}

/**
 * Pan and tilt are percentages of the fixture's range. They stay fractional, so a fade reaches
 * every position the fixture resolves, and `correctLightState` keeps them within 0-100.
 */
function interpolatePosition(start: number, end: number, t: number): number {
  return start + (end - start) * t
}

/**
 * The blend mode a transition draws with until it lands. A fade to transparent keeps the start's
 * mode, so the light moves on from what the layer showed. An opaque replace blends as mix, so the
 * layers below come up as it goes and the light never dips towards black.
 */
function fadeOutBlendMode(startState: RGBIO, endState: RGBIO): BlendMode {
  if ((endState.opacity ?? 1) !== 0) return endState.blendMode
  const startMode = startState.blendMode ?? 'replace'
  if (startMode !== 'replace') return startMode
  return (startState.opacity ?? 1) >= 1 ? 'mix' : endState.blendMode
}

/** How far a transition is through its duration at `now`, from 0 to 1. */
function progressAt(data: TransitionData, now: number): number {
  const duration = data.transition.transform.duration
  // Clamped at both ends. A transition started during this same tick is stamped after the frame
  // sampled its clock, so elapsed can be negative, and the easing curves are defined over 0 to 1.
  return duration > 0 ? Math.max(0, Math.min((now - data.startTime) / duration, 1)) : 1
}

/**
 * Samples a transition at `now`, which every layer in a frame shares so they move together.
 *
 * A zero duration lands on the end state at once. pan and tilt are interpolated only when an
 * endpoint defines one, and an endpoint that names just one of them holds that value throughout.
 */
export function stepTransition(data: TransitionData, now: number): TransitionStep {
  const { startState, endState, transition, shownEnd, turnedAt } = data

  const progress = progressAt(data, now)
  const curve = getEasingValue(progress, transition.transform.easing)
  // A turned fade runs the part of its curve left after the turn, scaled to go from 0 to 1.
  const easedProgress = turnedAt === undefined ? curve : (curve - turnedAt) / (1 - turnedAt)

  // A fade in its start's mode heads for what its add end shows, and lands on the end itself.
  const heading = progress < 1 && shownEnd ? shownEnd : endState
  // A fade to a layer that shows nothing holds the layer's colour and ramps only its opacity, so
  // the light moves in a straight line to what is below. It lands on the end colour.
  const colourTo = progress < 1 && (endState.opacity ?? 1) === 0 ? startState : heading
  const inFlightMode = shownEnd ? startState.blendMode : fadeOutBlendMode(startState, endState)
  const state: RGBIO = {
    red: interpolate(startState.red, colourTo.red, easedProgress),
    green: interpolate(startState.green, colourTo.green, easedProgress),
    blue: interpolate(startState.blue, colourTo.blue, easedProgress),
    intensity: interpolate(startState.intensity, colourTo.intensity, easedProgress),
    opacity: interpolateFloat(startState.opacity ?? 1.0, heading.opacity ?? 1.0, easedProgress),
    blendMode: progress < 1 ? inFlightMode : endState.blendMode,
  }

  if (startState.pan !== undefined || endState.pan !== undefined) {
    const startPan = startState.pan ?? endState.pan ?? 0
    const endPan = endState.pan ?? startState.pan ?? 0
    state.pan = interpolatePosition(startPan, endPan, easedProgress)
  }

  if (startState.tilt !== undefined || endState.tilt !== undefined) {
    const startTilt = startState.tilt ?? endState.tilt ?? 0
    const endTilt = endState.tilt ?? startState.tilt ?? 0
    state.tilt = interpolatePosition(startTilt, endTilt, easedProgress)
  }

  // Completion lands on the frame where elapsed reaches the duration, so the fade runs its full
  // length to the exact end colour.
  return { state: correctLightState(state), complete: progress >= 1 }
}

/**
 * Turns a transition toward a new end at `now`. It heads there from the colour it shows then, along
 * the rest of its easing curve, and lands when it was due to. Returns false, leaving it as it is,
 * once the fade has reached the end of its curve.
 */
export function turnTransition(data: TransitionData, endState: RGBIO, now: number): boolean {
  const curve = getEasingValue(progressAt(data, now), data.transition.transform.easing)
  if (curve >= 1) return false
  data.startState = stepTransition(data, now).state
  data.turnedAt = curve
  data.endState = { ...endState }
  data.transition.transform.color = endState
  return true
}
