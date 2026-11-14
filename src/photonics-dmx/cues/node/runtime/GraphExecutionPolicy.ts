/**
 * Policy that parameterizes GraphExecutionEngine behaviour for cue graphs vs effect graphs.
 */

import type { BaseEventNode, NetEventNode, NodeCueMode } from '../../types/nodeCueTypes'
import type { CompiledNetCue } from '../compiler/NodeCueCompiler'
import type { CompiledEffect } from '../compiler/EffectCompiler'
import type { CueData } from '../../types/cueTypes'
import { getCueDomain } from '../../domains'

/** Cue data or effect parameter payload. */
export type ExecutionParameters = CueData | Record<string, unknown>

/**
 * Whether a per-frame `cueData`-derived condition fires this frame: beat / measure, keyframe (any)
 * and directional keyframe-first/next/previous, and the vocal-note, star power, RB3 LED, fog and
 * instrument-note edges. Excludes the entry-only `cue-started`/`cue-called`, which depend on
 * session state rather than cueData. Shared by cue entry-node selection and by condition-based
 * action waits, so an event node and a `waitUntil` on the same condition mean the identical thing.
 * `triggerOnColorChange` is the per-node opt-in for led-N edges to also fire on a same-position
 * bank-colour change; it defaults off, so a caller with no node keeps plain on/off edge semantics.
 */
export function evaluateEventCondition(
  mode: NodeCueMode,
  eventType: string,
  cueData: CueData,
  triggerOnColorChange = false,
): boolean {
  // The entry-only events depend on session state rather than cueData, so they are answered here
  // rather than by a domain: no family gate can decide them from a frame alone.
  if (eventType === 'cue-started' || eventType === 'cue-called') {
    return false
  }
  return getCueDomain(mode).isEventTriggered(eventType, cueData, triggerOnColorChange)
}

/**
 * Policy aspect: which event types start execution.
 * Cue: cue-started, cue-called. Effect: effect-listener, one entry per declared listener.
 */
export type EntryEventConfig = readonly string[]

/**
 * Revisit rule: strict = visited nodes are never re-entered;
 * relaxed = action nodes and event raisers may be revisited (EffectExecutionEngine behaviour).
 */
export type RevisitPolicy = 'strict' | 'relaxed'

export interface GraphExecutionPolicy {
  /** Event types that start execution (e.g. ['cue-started', 'cue-called'] or effect-listener). */
  readonly entryEventTypes: EntryEventConfig
  /** When true, retain the most recent pending cue run while a cue lifecycle run is in progress; when it completes, one run is started with the latest params (cue only). */
  readonly queuing: boolean
  /** strict = no re-entry of visited nodes; relaxed = action/event-raiser may revisit. */
  readonly revisitPolicy: RevisitPolicy
  /** When true, first effect submission uses setEffect (consumed from session). */
  readonly useInitialClearPolicy: boolean
  /** When true, the run's effects draw over the look and a set replacing the look keeps them. */
  readonly overlay: boolean
  /** When true, this run can spawn nested effect runs (cue only). */
  readonly canInvokeEffects: boolean
  /** Prefix for logging and effect naming (e.g. "cue:groupId:cueType" or "effect:effectId"). */
  getLogPrefix(): string
  /**
   * Return entry event nodes for this execution.
   * Cue: event nodes from eventMap (triggered by params + entryContext.hasCueStartedFired); effect: single effect listener.
   */
  getEntryNodes(
    compiled: CompiledNetCue | CompiledEffect<BaseEventNode>,
    parameters: ExecutionParameters,
    entryContext?: { hasCueStartedFired?: boolean },
  ): BaseEventNode[]
}

/**
 * Shared cue-like graph policy (YARG visual cues and motion node cues share entry-node logic).
 */
function cueLikeGraphPolicy(
  groupId: string,
  cueId: string,
  useInitialClearPolicy: boolean,
  overlay: boolean,
): GraphExecutionPolicy {
  return {
    entryEventTypes: ['cue-started', 'cue-called'],
    queuing: true,
    revisitPolicy: 'strict',
    useInitialClearPolicy,
    overlay,
    canInvokeEffects: true,
    getLogPrefix: () => `cue:${groupId}:${cueId}`,
    getEntryNodes(compiled, parameters, entryContext): BaseEventNode[] {
      const cue = compiled as CompiledNetCue
      const hasCueStartedFired = entryContext?.hasCueStartedFired ?? false
      const cueData = parameters as CueData

      const isEventTriggered = (event: NetEventNode): boolean => {
        const eventType = event.eventType
        if (eventType === 'cue-started') {
          return !hasCueStartedFired
        }
        if (eventType === 'cue-called') {
          return true
        }
        return evaluateEventCondition(cue.mode, eventType, cueData, event.triggerOnColorChange)
      }

      const events = Array.from(cue.eventMap.values())
      const triggeredEvents = events.filter((e) => {
        const event = e as NetEventNode
        return event.eventType ? isEventTriggered(event) : false
      })

      const cueStarted = triggeredEvents.filter(
        (e) => (e as { eventType?: string }).eventType === 'cue-started',
      )
      const cueCalled = triggeredEvents.filter(
        (e) => (e as { eventType?: string }).eventType === 'cue-called',
      )
      const otherEvents = triggeredEvents.filter((e) => {
        const et = (e as { eventType?: string }).eventType
        return et !== 'cue-started' && et !== 'cue-called'
      })

      // cue-started runs only on first activation; cue-called every tick when present; other events when params match
      const ordered: BaseEventNode[] = []
      if (cueStarted.length > 0) {
        ordered.push(...cueStarted)
      }
      if (cueCalled.length > 0) {
        ordered.push(...cueCalled)
      }
      ordered.push(...otherEvents)
      return ordered
    },
  }
}

/**
 * Cue graph policy: entry events cue-started/cue-called, queuing on, strict revisit, can invoke effects.
 * First effect submission may use setEffect to clear prior effects (primary visual cue behaviour).
 */
export function cueGraphPolicy(groupId: string, cueId: string): GraphExecutionPolicy {
  return cueLikeGraphPolicy(groupId, cueId, true, false)
}

/**
 * Motion cue graph policy: never uses initial setEffect clear (motion runs alongside visuals).
 * Entry events match visual cues (`cue-started`, `cue-called`, beat/instrument, etc.).
 * Motion-pattern actions skip re-adding when the resolved config matches an active run (see NodeExecutionEngine).
 */
export function motionCueGraphPolicy(groupId: string, cueId: string): GraphExecutionPolicy {
  return cueLikeGraphPolicy(groupId, cueId, false, false)
}

/**
 * Secondary lighting cue graph policy: never uses the initial setEffect clear. A secondary look,
 * strobes among them, draws over the primary. Its first submission leaves the primary's effects
 * running, and a new primary's clear leaves a strobe's or star power's effects running.
 */
export function secondaryCueGraphPolicy(groupId: string, cueId: string): GraphExecutionPolicy {
  return cueLikeGraphPolicy(groupId, cueId, false, true)
}
