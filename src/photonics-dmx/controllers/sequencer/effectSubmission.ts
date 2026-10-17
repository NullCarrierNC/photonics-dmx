import type { Effect } from '../../types'
import { BLACKOUT_LAYER } from '../../constants/nodeConstants'

/**
 * The submission policy behind EffectManager's public add/set/replace variants. Every variant
 * runs the same pipeline (blackout layer check, validate, blackout gate, duplicate-name gate,
 * optional clear, group, apply), and the policy states where each variant differs. The blackout
 * gate is the same for every variant, so a timed blackout refuses each of them while it fades.
 */
export interface SubmissionPolicy {
  /**
   * How existing effects are handled: 'add' runs beside other layers (queueing behind the same
   * name), 'set' clears everything first, 'replace' cancels the targeted (layer, light) slots and
   * starts immediately, and 'update' carries a running effect of the same name over to the
   * submission where it can and replaces the rest.
   */
  mode: 'add' | 'set' | 'replace' | 'update'
  /** Refuse the submission when an effect with the same name is already running anywhere. */
  blockDuplicateName: boolean
  /**
   * For 'set' mode: a repeated layer-0 submission of the same name removes that effect's layer-0
   * run and starts the new one at once, and leaves every other layer as it is.
   */
  layer0RepeatRestarts: boolean
  /** Verb pair for the blackout and duplicate-name log lines. */
  verb: {
    imperative: 'add' | 'set' | 'replace' | 'update'
    progressive: 'adding' | 'setting' | 'replacing' | 'updating'
  }
}

export const ADD_EFFECT: SubmissionPolicy = {
  mode: 'add',
  blockDuplicateName: false,
  layer0RepeatRestarts: false,
  verb: { imperative: 'add', progressive: 'adding' },
}

export const REPLACE_EFFECT: SubmissionPolicy = {
  mode: 'replace',
  blockDuplicateName: false,
  layer0RepeatRestarts: false,
  verb: { imperative: 'replace', progressive: 'replacing' },
}

export const UPDATE_EFFECT: SubmissionPolicy = {
  mode: 'update',
  blockDuplicateName: false,
  layer0RepeatRestarts: false,
  verb: { imperative: 'update', progressive: 'updating' },
}

export const SET_EFFECT: SubmissionPolicy = {
  mode: 'set',
  blockDuplicateName: false,
  layer0RepeatRestarts: true,
  verb: { imperative: 'set', progressive: 'setting' },
}

export const ADD_EFFECT_UNBLOCKED_NAME: SubmissionPolicy = {
  mode: 'add',
  blockDuplicateName: true,
  layer0RepeatRestarts: false,
  verb: { imperative: 'add', progressive: 'adding' },
}

export const SET_EFFECT_UNBLOCKED_NAME: SubmissionPolicy = {
  mode: 'set',
  blockDuplicateName: true,
  layer0RepeatRestarts: false,
  verb: { imperative: 'set', progressive: 'setting' },
}

/**
 * What became of a submission: it was applied, it was refused because an effect of the same name
 * is already running, or a gate refused it (a blackout, or an effect that targets no light).
 */
export type SubmissionOutcome = 'applied' | 'duplicate-name' | 'refused'

/** Whether an effect has nothing to draw: no transitions, or none that targets a light. */
export function targetsNoLight(effect: Effect): boolean {
  return effect.transitions.every((transition) => transition.lights.length === 0)
}

/** Whether an effect draws on the blackout's layer, which the sequencer keeps for the blackout. */
export function drawsOnBlackoutLayer(effect: Effect): boolean {
  return effect.transitions.some((transition) => transition.layer >= BLACKOUT_LAYER)
}
