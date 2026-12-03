import { INetCue, CueStyle } from '../../interfaces/INetCue'
import { CueData } from '../../types/cueTypes'
import { ILightingController } from '../../../controllers/sequencer/interfaces'
import { DmxLightManager } from '../../../controllers/DmxLightManager'
import { CompiledNetCue } from '../compiler/NodeCueCompiler'
import { EffectRegistry } from './EffectRegistry'
import type { NodeCueDebugSwitch, NodeRuntimeCallbacks, VariableValue } from './executionTypes'
import { CueSession } from './CueSession'
import { GraphExecutionEngine } from './GraphExecutionEngine'
import type { GraphExecutionPolicy } from './GraphExecutionPolicy'
import type { NetNodeCueDefinition } from '../../types/nodeCueTypes'
import type { RuntimeBroadcaster } from '../../../runtime/broadcaster'
import { noopRuntimeBroadcaster } from '../../../runtime/broadcaster'
import { UnknownValueWarnings } from './valueResolver'
import { drawsOnStrobeGroup } from '../strobeGroupRule'
import { sequencerStore } from '../../registries/cueRegistrySupport'

/** Per-sequencer runtime state for one cue. */
interface NodeCueRunState {
  /** Lazily (re)created after construction or onStop; cancelled and nulled on stop so the next
   *  execute starts with a fresh engine but the session's accumulated state survives. */
  engine: GraphExecutionEngine | null
  session: CueSession
  /** The effects a retired run left showing, by name and layer, for the next stop to take off. */
  leftEffects: Map<string, number>
  /** The motion patterns a retired run left running, for the next stop to take off. */
  leftMotionPatterns: Set<string>
}

/**
 * Shared runtime for the node cues that run on a rig: session and engine lifecycle keyed per
 * sequencer, so multiple rigs running the same cue each get their own state without sharing it.
 *
 * Subclasses supply what differs between a lighting cue and a motion cue through the hooks below:
 * the execution policy, how the session is built, the cue's identity and style, and whether a stop
 * leaves submitted effects in place.
 */
export abstract class BaseNodeCue implements INetCue {
  /**
   * Cross-group variable stores, one per sequencer, shared by every lighting and motion cue in
   * every group on it. A group's release and a cue's stop keep it, so the value carries across
   * group rotation. The sequencer's release drops it.
   */
  private static crossGroupVarStores = new Map<ILightingController, Map<string, VariableValue>>()

  protected readonly groupId: string
  protected readonly compiledCue: CompiledNetCue
  private readonly effectRegistry: EffectRegistry
  private readonly runtimeCallbacks?: NodeRuntimeCallbacks
  private readonly runtimeBroadcaster: RuntimeBroadcaster
  private readonly debug?: NodeCueDebugSwitch
  private readonly states = new Map<ILightingController, NodeCueRunState>()
  private readonly unknownValues: UnknownValueWarnings

  constructor(
    groupId: string,
    compiledCue: CompiledNetCue,
    effectRegistry?: EffectRegistry,
    runtimeCallbacks?: NodeRuntimeCallbacks,
    runtimeBroadcaster?: RuntimeBroadcaster,
    debug?: NodeCueDebugSwitch,
  ) {
    this.groupId = groupId
    this.compiledCue = compiledCue
    this.effectRegistry = effectRegistry ?? new EffectRegistry()
    this.runtimeCallbacks = runtimeCallbacks
    this.runtimeBroadcaster = runtimeBroadcaster ?? noopRuntimeBroadcaster()
    this.debug = debug
    this.unknownValues = new UnknownValueWarnings(this.id, drawsOnStrobeGroup(this.definition))
  }

  // --- hooks for the genuine differences --------------------------------------

  /** Entry-node and effect-clear policy for this kind of cue. */
  protected abstract policyFor(cueId: string): GraphExecutionPolicy

  /**
   * The variable store this cue's session starts from. Lighting cues share a group-level store so
   * one cue can hand state to another in the same group, motion cues start fresh.
   */
  protected abstract sessionStoreFor(
    sequencer: ILightingController,
  ): Map<string, VariableValue> | undefined

  /** Whether a stop leaves already-submitted effects on the sequencer. */
  protected abstract get skipEffectRemovalOnStop(): boolean

  /** Called when a sequencer is released, for state held outside {@link states}. */
  protected onSequencerReleased(_sequencer: ILightingController): void {
    // default: nothing beyond the per-sequencer state the base already drops
  }

  protected get definition(): NetNodeCueDefinition {
    return this.compiledCue.definition as NetNodeCueDefinition
  }

  abstract get cueId(): string
  abstract get style(): CueStyle

  get id(): string {
    return `${this.groupId}:${this.definition.id}`
  }

  get description(): string | undefined {
    return this.definition.description
  }

  // --- shared lifecycle -------------------------------------------------------

  private getOrCreateState(
    sequencer: ILightingController,
    lightManager: DmxLightManager,
  ): NodeCueRunState {
    let state = this.states.get(sequencer)
    if (!state) {
      state = {
        engine: null,
        session: new CueSession(
          this.sessionStoreFor(sequencer),
          sequencerStore(BaseNodeCue.crossGroupVarStores, sequencer),
        ),
        leftEffects: new Map(),
        leftMotionPatterns: new Set(),
      }
      this.states.set(sequencer, state)
    }
    if (!state.engine) {
      // Each activation starts with its declared variables seeded. A stop clears the cue-scoped
      // ones, and group-scoped ones already set keep their value.
      state.session.initializeVariables(
        this.definition.variables ?? [],
        this.compiledCue.groupVariables ?? [],
      )
      const cueId = this.id
      state.engine = GraphExecutionEngine.forCue(
        this.compiledCue,
        cueId,
        this.policyFor(cueId),
        state.session,
        sequencer,
        lightManager,
        this.runtimeBroadcaster,
        this.effectRegistry,
        this.definition.variables ?? [],
        this.runtimeCallbacks,
        this.debug,
        this.unknownValues,
      )
    }
    return state
  }

  /**
   * Starts a cue run. {@link INetCue.execute} keeps the wider `void | Promise<void>`, which is what
   * `BaseAudioNodeCue` returns.
   */
  execute(
    parameters: CueData,
    sequencer: ILightingController,
    lightManager: DmxLightManager,
  ): void {
    const state = this.getOrCreateState(sequencer, lightManager)
    state.engine!.startCueRun(parameters, {
      hasCueStartedFired: state.session.hasCueStartedFired(),
    })
  }

  /** Stops the run on the rig `sequencer` drives. */
  onStop(sequencer: ILightingController): void {
    this.stopRuns(sequencer)
  }

  onStopEveryRig(): void {
    this.stopRuns()
  }

  /** Retires the run on the rig `sequencer` drives, keeping what it shows for the next stop. */
  retire(sequencer: ILightingController): void {
    const state = this.states.get(sequencer)
    if (!state?.engine) return
    const left = state.engine.cancelLeavingLook()
    for (const [name, layer] of left.effects) state.leftEffects.set(name, layer)
    for (const name of left.motionPatterns) state.leftMotionPatterns.add(name)
    state.engine = null
    state.session.resetForStop()
  }

  /** Stops every rig's run, or with `only` that rig's alone. */
  private stopRuns(only?: ILightingController): void {
    for (const [rig, state] of this.states) {
      if (only && rig !== only) continue
      state.engine?.cancelAll(this.skipEffectRemovalOnStop)
      if (!this.skipEffectRemovalOnStop) {
        for (const [name, layer] of state.leftEffects) rig.removeEffect(name, layer)
        for (const name of state.leftMotionPatterns) rig.removeMotionPattern(name)
      }
      state.leftEffects.clear()
      state.leftMotionPatterns.clear()
      state.engine = null
      state.session.resetForStop()
    }
  }

  /**
   * Drops the per-sequencer state entry so a disposed chain's sequencer reference can be
   * garbage collected. Without this hook the cue instance (a registry singleton) would
   * accumulate one stale entry per `restartControllers` cycle.
   */
  releaseSequencer(sequencer: ILightingController): void {
    const state = this.states.get(sequencer)
    if (!state) return
    state.engine?.cancelAll(this.skipEffectRemovalOnStop)
    this.states.delete(sequencer)
    // Every cue that shared the cross-group store is releasing the same sequencer in the same
    // teardown, so the first release drops it and later ones find no entry.
    BaseNodeCue.crossGroupVarStores.delete(sequencer)
    this.onSequencerReleased(sequencer)
  }

  onPause(): void {
    // Optional INetCue lifecycle; no-op for node cues
  }
}
