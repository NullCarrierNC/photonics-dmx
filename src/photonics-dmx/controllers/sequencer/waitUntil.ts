import type { EffectTransition } from '../../types/effects'
import type { WaitCondition } from '../../types/songEvents'
import type { LightEffectState } from './interfaces'

/**
 * How many times a counted wait runs, for `waitFor` and `waitUntil` alike. An unset count is once,
 * and a count of 0 or less is no wait. An event wait rounds up, so 2.5 waits three events, and a
 * delay multiplies its time by the count.
 */
function waitRepeats(count: number | undefined): number {
  if (count === undefined) return 1
  return count > 0 ? count : 0
}

/** How many events a wait counted `count` times needs. */
function eventsToWait(count: number | undefined): number {
  return Math.ceil(waitRepeats(count))
}

/** How long a delay wait of `time` counted `count` times lasts. */
function delayMs(time: number, count: number | undefined): number {
  const ms = waitRepeats(count) * time
  return ms > 0 ? ms : 0
}

/** How long a transition waiting on a delay waits before it starts. */
export function waitForDelayMs(transition: EffectTransition): number {
  return delayMs(transition.waitForTime, transition.waitForConditionCount)
}

/** How long a transition held until a delay holds its end colour, or 0 when it holds for none. */
export function holdDelayMs(transition: EffectTransition): number {
  return transition.waitUntilCondition === 'delay'
    ? delayMs(transition.waitUntilTime, transition.waitUntilConditionCount)
    : 0
}

/** How many events a transition waiting on an event waits for before it starts. */
export function eventsBeforeStart(transition: EffectTransition): number {
  return eventsToWait(transition.waitForConditionCount)
}

/** Whether a transition waits for anything before it starts. */
export function waitsBeforeStart(transition: EffectTransition): boolean {
  switch (transition.waitForCondition) {
    case 'none':
      return false
    case 'delay':
      return waitForDelayMs(transition) > 0
    default:
      return eventsToWait(transition.waitForConditionCount) > 0
  }
}

/** Whether a light's first transition waits before it starts. */
export function firstTransitionWaits(transitions: EffectTransition[], lightId: string): boolean {
  const first = transitions.find((t) => t.lights.some((l) => l.id === lightId))
  return first !== undefined && waitsBeforeStart(first)
}

/** Whether a hold until an event needs none of its events. */
export function holdNeedsNoEvent(transition: EffectTransition): boolean {
  return eventsToWait(transition.waitUntilConditionCount) === 0
}

/**
 * Counts one event towards a wait counted `count` times. The tally lives on the effect, so its
 * transitions keep their authored counts.
 *
 * @returns true when the wait is over.
 */
export function countWaitEvent(effect: LightEffectState, count: number | undefined): boolean {
  const left = (effect.eventsLeft ?? eventsToWait(count)) - 1
  if (left > 0) {
    effect.eventsLeft = left
    return false
  }
  effect.eventsLeft = undefined
  return true
}

/**
 * The tempo events a hold counts only from frames after the one it began in, so a chase step shown
 * on a beat frame holds through that beat. A keyframe or note ends a hold in the frame its step
 * began, which is how a toggle authored on keyframes answers one arriving with its cue.
 */
const FRAME_GATED_HOLDS: ReadonlySet<WaitCondition> = new Set<WaitCondition>(['beat', 'measure'])

/** Prepares the transition an effect has just moved on to. */
export type PrepareTransition = (
  effect: LightEffectState,
  transition: EffectTransition,
  currentTime: number,
) => void

/**
 * Moves an effect past its current transition. With `prepare`, the next transition, if there is
 * one, is prepared at once. Without it, the next frame's pass prepares it from `idle`.
 */
function advancePastTransition(
  effect: LightEffectState,
  currentTime: number,
  prepare?: PrepareTransition,
): void {
  effect.currentTransitionIndex += 1
  effect.state = 'idle'
  if (prepare && effect.currentTransitionIndex < effect.transitions.length) {
    prepare(effect, effect.transitions[effect.currentTransitionIndex], currentTime)
  }
}

/**
 * Applies a transition's `waitUntil` clause to an effect that has just reached its end colour.
 *
 * The scheduler and both transition-engine paths run this, so a zero count means the same thing
 * wherever a transition is advanced.
 *
 * The `none` case is left to each caller: one advances straight away and one holds a frame so the
 * blend pass can run, so each keeps its own branch for it.
 *
 * @param publishedFrames The light transition controller's published frame count, which a beat or
 *   measure hold records so {@link countHoldEvent} can tell a later frame's event from this one's.
 * @param prepare Prepares the next transition when the effect advances at once.
 * @returns true when the effect advanced past this transition.
 */
export function applyWaitUntil(
  effect: LightEffectState,
  transition: EffectTransition,
  currentTime: number,
  publishedFrames: number,
  prepare?: PrepareTransition,
): boolean {
  effect.eventsLeft = undefined
  if (transition.waitUntilCondition !== 'delay' && holdNeedsNoEvent(transition)) {
    advancePastTransition(effect, currentTime, prepare)
    return true
  }

  effect.transitionStartTime = currentTime
  if (transition.waitUntilCondition === 'delay') {
    effect.waitEndTime =
      currentTime + delayMs(transition.waitUntilTime, transition.waitUntilConditionCount)
    return false
  }

  effect.waitEndTime = currentTime
  effect.holdSinceFrame = FRAME_GATED_HOLDS.has(transition.waitUntilCondition)
    ? publishedFrames
    : undefined
  return false
}

/**
 * Counts one occurrence of the event a held transition waits until, ending the hold on the last
 * one its count needs.
 *
 * A beat or measure counts only once a frame has published since the hold began, so a step started
 * or submitted in the frame of a beat shows until the next one. A transition waiting to start
 * takes that frame's beat.
 *
 * @returns true when the hold ended.
 */
export function countHoldEvent(
  effect: LightEffectState,
  transition: EffectTransition,
  currentTime: number,
  publishedFrames: number,
  prepare: PrepareTransition,
): boolean {
  if (effect.holdSinceFrame !== undefined && publishedFrames <= effect.holdSinceFrame) {
    return false
  }
  if (!countWaitEvent(effect, transition.waitUntilConditionCount)) return false
  advancePastTransition(effect, currentTime, prepare)
  return true
}
