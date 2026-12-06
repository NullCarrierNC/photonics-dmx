/**
 * Owns per-activation runtime state for a node cue instance. Responsibilities:
 * - Cue-, group- and cross-group-level variable stores (shared with the execution engine).
 * - First-submission policy: whether the next effect submission should use setEffect (consumed once per activation).
 * - cue-started fired flag.
 * - resetForStop(): clears cue-level state on stop. The group and cross-group stores are preserved
 *   so state can accumulate across activations.
 *
 * The group-level store may be supplied by the caller so it can be shared across every cue
 * in the same group (per sequencer), and the cross-group store so it can be shared across every
 * group (per sequencer). Either one omitted is a private store the session owns.
 */

import { VariableValue, variableValue } from './executionTypes'
import type { VariableDefinition } from '../../types/nodeCueTypes'

export class CueSession {
  private readonly cueLevelVarStore = new Map<string, VariableValue>()
  private readonly groupLevelVarStore: Map<string, VariableValue>
  private readonly crossGroupVarStore: Map<string, VariableValue>
  private cueStartedFired = false
  /** Shared ref for engine: when true, next effect submission uses setEffect; engine sets .use = false when consumed. */
  private readonly firstSubmissionUsesSetEffectRef = { use: false }
  private clearedForThisActivation = false

  /**
   * @param groupLevelVarStore Optional shared group-level store. Pass the same Map to every
   * CueSession in a group (per sequencer) so cue-group-scoped variables are shared between cues.
   * @param crossGroupVarStore Optional shared cross-group store. Pass the same Map to every
   * CueSession on a sequencer so cross-group-scoped variables are shared between groups. A caller
   * that passes none gets a store private to this session, where a cross-group variable lives
   * per session.
   */
  constructor(
    groupLevelVarStore?: Map<string, VariableValue>,
    crossGroupVarStore?: Map<string, VariableValue>,
  ) {
    this.groupLevelVarStore = groupLevelVarStore ?? new Map<string, VariableValue>()
    this.crossGroupVarStore = crossGroupVarStore ?? new Map<string, VariableValue>()
  }

  getCueLevelVarStore(): Map<string, VariableValue> {
    return this.cueLevelVarStore
  }

  getGroupLevelVarStore(): Map<string, VariableValue> {
    return this.groupLevelVarStore
  }

  getCrossGroupVarStore(): Map<string, VariableValue> {
    return this.crossGroupVarStore
  }

  /** Engine uses this ref; when primary runs with cue-started/cue-called we set .use = true. */
  getFirstSubmissionUsesSetEffectRef(): { use: boolean } {
    return this.firstSubmissionUsesSetEffectRef
  }

  /**
   * Explicit policy: consume and return whether the next effect submission should use setEffect.
   * Returns true at most once per activation (until setFirstSubmissionUsesSetEffect is called again).
   * Use this when the engine supports an optional consumeInitialClearPolicy callback.
   */
  consumeInitialClearPolicy(): boolean {
    const value = this.firstSubmissionUsesSetEffectRef.use
    this.firstSubmissionUsesSetEffectRef.use = false
    return value
  }

  /** Whether first submission has already been set this activation (for initial clear policy). */
  getClearedForThisActivation(): boolean {
    return this.clearedForThisActivation
  }

  /** Call when primary cue starts with cue-started/cue-called; sets first submission to use setEffect. */
  setFirstSubmissionUsesSetEffect(): void {
    this.firstSubmissionUsesSetEffectRef.use = true
    this.clearedForThisActivation = true
  }

  hasCueStartedFired(): boolean {
    return this.cueStartedFired
  }

  markCueStartedFired(): void {
    this.cueStartedFired = true
  }

  /**
   * Initialize variable stores from compiled cue/group definitions. Route by scope: cue ->
   * cueLevelVarStore, cue-group -> groupLevelVarStore, cross-group -> crossGroupVarStore. A value
   * already in its store is kept, so the first cue to declare a shared variable seeds it.
   */
  initializeVariables(
    cueVariables: VariableDefinition[],
    groupVariables: VariableDefinition[],
  ): void {
    for (const varDef of cueVariables) {
      const store =
        varDef.scope === 'cue'
          ? this.cueLevelVarStore
          : varDef.scope === 'cross-group'
            ? this.crossGroupVarStore
            : this.groupLevelVarStore
      if (!store.has(varDef.name)) {
        store.set(varDef.name, variableValue(varDef.type, varDef.initialValue))
      }
    }
    for (const varDef of groupVariables) {
      if (!this.groupLevelVarStore.has(varDef.name)) {
        this.groupLevelVarStore.set(varDef.name, variableValue(varDef.type, varDef.initialValue))
      }
    }
  }

  /**
   * Reset cue-level store and re-seed from definitions (e.g. on cue-started). Only cue-scoped
   * variables, the shared stores are preserved.
   */
  resetCueLevelVariables(cueVariables: VariableDefinition[]): void {
    this.cueLevelVarStore.clear()
    for (const varDef of cueVariables) {
      if (varDef.scope === 'cue') {
        this.cueLevelVarStore.set(varDef.name, variableValue(varDef.type, varDef.initialValue))
      }
    }
  }

  /**
   * Called on stop: reset cue-level state for next activation.
   * The group and cross-group stores are kept, so state built up across activations survives stop.
   */
  resetForStop(): void {
    this.cueLevelVarStore.clear()
    this.cueStartedFired = false
    this.firstSubmissionUsesSetEffectRef.use = false
    this.clearedForThisActivation = false
  }
}
