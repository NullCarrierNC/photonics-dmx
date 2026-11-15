/**
 * Execution engine for effect node graphs.
 * Similar to NodeExecutionEngine but for effects triggered by cues.
 */

import { ILightingController } from '../../../controllers/sequencer/interfaces'
import { DmxLightManager } from '../../../controllers/DmxLightManager'
import { CueData } from '../../types/cueTypes'
import { AudioCueData } from '../../types/audioCueTypes'
import { CompiledEffect } from '../compiler/EffectCompiler'
import type { NodeCueMode } from '../../types/nodeCueTypes'
import {
  ActionNode,
  BaseEventNode,
  EffectEventListenerNode,
  EventListenerNode,
  LogicNode,
} from '../../types/nodeCueTypes'
import { ExecutionContext } from './ExecutionContext'
import { VariableValue, NodeRuntimeCallbacks, variableValue } from './executionTypes'
import { BaseNodeExecutionEngine, CompiledGraph } from './BaseNodeExecutionEngine'
import { RevisitPolicy } from './GraphExecutionPolicy'
import { resolveNumber, type UnknownValueWarnings } from './valueResolver'
import type { RuntimeBroadcaster } from '../../../runtime/broadcaster'
import type { Effect } from '../../../types'
import { createLogger } from '../../../../shared/logger'
const log = createLogger('EffectExecutionEngine')

/** Optional collaborators for an {@link EffectExecutionEngine}; omitted fields fall back to defaults. */
export interface EffectExecutionEngineOptions {
  firstSubmissionUsesSetEffectRef?: { use: boolean }
  runtimeCallbacks?: NodeRuntimeCallbacks
  consumeInitialClearPolicy?: () => boolean
  /** Whether the raising cue draws over the look. */
  overlay?: boolean
  /** The id of the raising cue, which the effect's submissions name as their source. */
  source?: string
  /** Re-entry policy; defaults to 'relaxed'. */
  revisitPolicy?: RevisitPolicy
  /**
   * The domain of the cue that raised this effect. Required: an effect reads cue data from the
   * frame that triggered it, so it must resolve against the raiser's family rather than the effect
   * tree's own EffectMode.
   */
  callerMode: NodeCueMode
  /** The warnings of the cue that raised this effect, which report under that cue. */
  unknownValues: UnknownValueWarnings
  /**
   * The effects, by name and layer, that a cancelled run of the same raiser left showing. This
   * engine's run draws over them from the look they show, and they are removed once it goes idle.
   */
  takeOver?: ReadonlyMap<string, number>
}

export class EffectExecutionEngine extends BaseNodeExecutionEngine {
  private static nextInstanceId = 0
  private instanceId: number

  private compiledEffect: CompiledEffect<BaseEventNode>
  private effectVarStore: Map<string, VariableValue> // Effect-local variables
  private parameterValues: ReadonlyMap<string, VariableValue>
  private callerCueData: CueData | AudioCueData // Cue data from caller
  private onIdleCallback?: () => void // Called when all contexts complete
  /** Prevents re-entrant onIdleCallback when triggerEffect completes synchronously (e.g. persistent raiser re-trigger). */
  private firingIdle = false
  /** Whether a blocking action of the latest run was cancelled before it finished. */
  private runCancelled = false
  /** The layer and light slots that blocking actions of the latest run lost, by `layer:light`. */
  private readonly lostSlots = new Map<string, { layer: number; lightId: string }>()
  /** The timer checking once a frame whether the lost slots are free, while a re-run waits. */
  private slotTimer: ReturnType<typeof setTimeout> | undefined
  /** Callback-backed effects still running in sequencer for this engine instance. */
  private pendingCallbackEffects: Set<string> = new Set()
  private readonly revisitPolicyValue: RevisitPolicy
  private readonly callerMode: NodeCueMode
  private readonly unknownValues: UnknownValueWarnings
  /** Removes the effects taken over from a cancelled run, once this engine goes idle. */
  private releaseTakenOver?: () => void

  private maybeFireIdle(): void {
    if (this.activeContexts.size > 0 || this.pendingCallbackEffects.size > 0) return
    this.releaseTakenOver?.()
    this.releaseTakenOver = undefined
    if (this.onIdleCallback) {
      if (this.firingIdle) return
      this.firingIdle = true
      queueMicrotask(() => {
        try {
          this.onIdleCallback?.()
        } finally {
          this.firingIdle = false
        }
      })
    }
  }

  constructor(
    compiledEffect: CompiledEffect<BaseEventNode>,
    sequencer: ILightingController,
    lightManager: DmxLightManager,
    broadcaster: RuntimeBroadcaster,
    parameterValues: ReadonlyMap<string, VariableValue>,
    callerCueData: CueData | AudioCueData,
    options: EffectExecutionEngineOptions,
  ) {
    super({
      sequencer,
      lightManager,
      broadcaster,
      variableDefinitions: compiledEffect.definition.variables ?? [],
      firstSubmissionUsesSetEffectRef: options.firstSubmissionUsesSetEffectRef,
      runtimeCallbacks: options.runtimeCallbacks,
      consumeInitialClearPolicy: options.consumeInitialClearPolicy,
      overlay: options.overlay,
      source: options.source,
    })
    this.instanceId = ++EffectExecutionEngine.nextInstanceId
    if (options.takeOver) {
      this.releaseTakenOver = this.awaitedEffects.holdForTakeOver(options.takeOver)
    }
    this.compiledEffect = compiledEffect
    this.parameterValues = parameterValues
    this.callerCueData = callerCueData
    this.revisitPolicyValue = options.revisitPolicy ?? 'relaxed'
    this.callerMode = options.callerMode
    this.unknownValues = options.unknownValues

    // Initialize effect-local variable store
    this.effectVarStore = new Map()
    this.initializeVariables()

    // Register runtime event listeners
    this.registerEventListeners()
  }

  protected get compiled(): CompiledGraph {
    return this.compiledEffect
  }

  /**
   * The raising cue's domain, not the effect tree's: RB3 cues raise effects from the yarg effect
   * tree, and cue data read inside such an effect resolves against the rb3 frame that raised it.
   * Reading the effect's own EffectMode would send rb3 frames through the yarg extractor.
   */
  protected get mode(): NodeCueMode {
    return this.callerMode
  }

  protected get revisitPolicy(): RevisitPolicy {
    return this.revisitPolicyValue
  }

  protected getEmitCueId(): string {
    return this.compiledEffect.definition.id
  }

  /**
   * Effect naming: `effect_${defId}_${instanceId}_${nodeId}` (+ `:${iterKey}` inside a
   * for-each body).
   */
  protected buildEffectName(actionNodeId: string, iterKey?: string): string {
    const base = `effect_${this.compiledEffect.definition.id}_${this.instanceId}_${actionNodeId}`
    return iterKey !== undefined ? `${base}:${iterKey}` : base
  }

  /** Effect chain naming inserts a `_chain_` infix off the first node id. */
  protected override buildChainEffectName(firstActionNodeId: string, iterKey?: string): string {
    const base = `effect_${this.compiledEffect.definition.id}_${this.instanceId}_chain_${firstActionNodeId}`
    return iterKey !== undefined ? `${base}:${iterKey}` : base
  }

  /** Effects do not support motion-pattern actions yet: warn and skip. */
  protected handleMotionPatternAction(action: ActionNode, context: ExecutionContext): boolean {
    log.warn(`motion-pattern not yet supported in effects (action ${action.id})`)
    this.continueToNextNodes(action.id, context)
    return true
  }

  /** Track callback-backed effect submissions so isBusy() reflects pending sequencer work. */
  protected override markPendingCallbackEffect(effectName: string): void {
    this.pendingCallbackEffects.add(effectName)
  }

  protected override clearPendingCallbackEffect(effectName: string): void {
    this.pendingCallbackEffects.delete(effectName)
  }

  protected override onBlockingEffectCancelled(effect: Effect): void {
    for (const { layer, lights } of effect.transitions) {
      for (const light of lights) {
        this.lostSlots.set(`${layer}:${light.id}`, { layer, lightId: light.id })
      }
    }
  }

  protected override batchOptions(_context: ExecutionContext): {
    onBlocked?: () => void
    onNodeError?: (nodeId: string, error: unknown) => void
  } {
    return {
      onNodeError: (nodeId, error) => {
        const msg = error instanceof Error ? error.message : String(error)
        this.emitRuntimeError(nodeId, msg)
        log.error(`Error executing node ${nodeId}:`, error)
      },
    }
  }

  /** Effects always re-enter continueExecution so the batch wrapper handles completion/idle. */
  protected override continueOrComplete(targets: string[], context: ExecutionContext): void {
    this.continueExecution(targets, context)
  }

  /**
   * Effect contexts have no onNodeComplete callback, so completing a blocking action must
   * advance the phase, continue downstream, and fire the idle check inline.
   */
  protected override onBlockingActionComplete(
    nodeId: string,
    context: ExecutionContext,
    cancelled = false,
  ): void {
    if (cancelled) {
      // Effect force-cleared or displaced: release the action so the context can settle, without
      // advancing. A context with nothing left in flight is finished here rather than held.
      this.runCancelled = true
      context.completeActionSilent(nodeId)
      if (context.tryComplete()) {
        context.dispose()
      }
      this.maybeFireIdle()
      return
    }
    context.advancePhase()
    context.completeAction(nodeId)
    this.continueToNextNodes(nodeId, context)
    this.maybeFireIdle()
  }

  /**
   * Initialize effect variables with their default values.
   */
  private initializeVariables(): void {
    for (const varDef of this.variableDefinitions) {
      this.effectVarStore.set(varDef.name, variableValue(varDef.type, varDef.initialValue))
    }
  }

  /**
   * Whether a blocking action of the latest run was cancelled before it finished, by another
   * effect taking its slot or by a clear.
   */
  public wasRunCancelled(): boolean {
    return this.runCancelled
  }

  /**
   * Run the effect again once every slot the latest run lost is free, checking once a frame. The
   * engine stays busy meanwhile, so its raiser holds off a re-call.
   */
  public rerunWhenSlotsFree(cueData: CueData | AudioCueData): void {
    const check = (): void => {
      const free = [...this.lostSlots.values()].every(({ layer, lightId }) =>
        this.sequencer.isLayerFreeForLight(layer, lightId),
      )
      if (!free) {
        this.slotTimer = setTimeout(check, this.sequencer.getFrameIntervalMs())
        return
      }
      this.slotTimer = undefined
      this.triggerEffect(cueData)
    }
    this.slotTimer = setTimeout(check, this.sequencer.getFrameIntervalMs())
  }

  /**
   * Trigger the effect by starting execution from the effect listener.
   */
  public triggerEffect(cueData: CueData | AudioCueData): void {
    this.runCancelled = false
    this.lostSlots.clear()
    // An effect may declare more than one effect-listener (the compiler allows it); trigger every
    // one, each from its own execution context, so all authored entry points run.
    const effectListeners = Array.from(this.compiledEffect.effectListenerMap.values())
    if (effectListeners.length === 0) {
      // Nothing will run, so report idle rather than leaving the raiser waiting on a run that
      // never starts. The compiler rejects such an effect; a hand-built one can still reach here.
      log.warn('No effect listener found in effect')
      this.maybeFireIdle()
      return
    }

    for (const effectListener of effectListeners) {
      // Apply parameter values to effect variables
      this.applyParameterValues(effectListener)

      // Create execution context with caller's cue data. cueLevelVarStore is the effect's
      // var store so resolveActionTiming() reads waitUntilCondition/waitUntilTime from it.
      const context = new ExecutionContext(
        effectListener,
        cueData, // Pass caller's cue data
        this.effectVarStore, // Use effect-local variables as "cue-level"
        new Map(), // No group-level variables for effects
        this.unknownValues,
        new Map(), // nor cross-group ones
      )

      context.setOnContextComplete(() => {
        this.activeContexts.delete(context.id)
        this.maybeFireIdle()
      })

      this.activeContexts.set(context.id, context)

      this.emitNodeExecution('activated', effectListener.id)
      this.emitNodeExecution('deactivated', effectListener.id)

      // Get outgoing edges from effect listener and start execution
      const { adjacency } = this.compiledEffect
      const outgoing = adjacency.get(effectListener.id) ?? []
      const nextNodes = outgoing.map((conn) => conn.to)

      if (nextNodes.length > 0) {
        this.continueExecution(nextNodes, context)
      } else {
        // No children - context completes immediately
        this.activeContexts.delete(context.id)
        this.maybeFireIdle()
      }
    }
  }

  /**
   * Apply parameter values to effect variables.
   * Parameters are variables with isParameter: true in the effect definition. Each takes the value
   * the raiser (NodeExecutionEngine) resolved as its declared type, or else its initial value.
   */
  private applyParameterValues(_listener: EffectEventListenerNode): void {
    const parameterVars = this.variableDefinitions.filter((v) => v.isParameter)

    for (const paramVar of parameterVars) {
      this.effectVarStore.set(
        paramVar.name,
        this.parameterValues.get(paramVar.name) ??
          variableValue(paramVar.type, paramVar.initialValue),
      )
    }
  }

  /** Effect-specific node kind: event-listener (only triggered by events, never executed directly). */
  protected override dispatchSpecialNode(nodeId: string, _context: ExecutionContext): boolean {
    return this.compiledEffect.eventListenerMap.has(nodeId)
  }

  /** Effects support for-each-light group batching via the node's groupSize ValueSource. */
  protected override resolveForEachGroupSize(
    logicNode: LogicNode & { logicType: 'for-each-light' },
    context: ExecutionContext,
  ): number {
    if (logicNode.groupSize) {
      const resolved = resolveNumber(logicNode.groupSize, context)
      if (typeof resolved === 'number' && !Number.isNaN(resolved) && resolved > 0) {
        return Math.floor(resolved)
      }
    }
    return 1
  }

  /** Effect listeners always run against the caller's cue data, not the running context's. */
  protected override listenerCueData(): CueData | AudioCueData {
    return this.callerCueData
  }

  /**
   * Start execution from a runtime event listener.
   */
  protected startListenerExecution(
    listener: EventListenerNode,
    cueData: CueData | AudioCueData,
  ): void {
    const context = new ExecutionContext(
      listener,
      cueData,
      this.effectVarStore,
      new Map(),
      this.unknownValues,
      new Map(),
    )

    context.setOnContextComplete(() => {
      this.activeContexts.delete(context.id)
      this.maybeFireIdle()
    })

    this.activeContexts.set(context.id, context)

    this.emitNodeExecution('activated', listener.id)
    this.emitNodeExecution('deactivated', listener.id)

    const { adjacency } = this.compiledEffect
    const outgoing = adjacency.get(listener.id) ?? []
    this.continueExecution(
      outgoing.map((conn) => conn.to),
      context,
    )
  }

  /**
   * Check if the effect has any active execution contexts.
   */
  public hasActiveContexts(): boolean {
    return this.activeContexts.size > 0
  }

  /**
   * True while the effect is running: has active contexts or callback-backed effects still pending.
   * Use this to block retriggers until the effect is truly idle (matches when onIdle fires).
   */
  public isBusy(): boolean {
    return (
      this.activeContexts.size > 0 ||
      this.pendingCallbackEffects.size > 0 ||
      this.slotTimer !== undefined
    )
  }

  /**
   * Set a callback to be invoked when the effect becomes idle (no active contexts and no
   * pending callback-backed effects).
   */
  public setOnIdle(callback: () => void): void {
    this.onIdleCallback = callback
  }

  /**
   * Cancel every run as {@link cancelAll} with `skipEffectRemoval` does, and return the effects
   * left showing, by name and layer, for the caller to remove once their lights are taken over.
   * Those still held for this engine's own runs are among them.
   */
  public cancelLeavingEffects(): Map<string, number> {
    const showing = new Map([...this.awaitedEffects.held(), ...this.submittedEffects])
    this.cancelAll(true)
    return showing
  }

  /** Clear effect-only idle/pending state on cancel. */
  protected override onCancelFinish(): void {
    this.pendingCallbackEffects.clear()
    this.onIdleCallback = undefined
    clearTimeout(this.slotTimer)
    this.slotTimer = undefined
  }

  /**
   * Get execution state for debugging.
   */
  public getExecutionState() {
    return {
      activeContexts: this.activeContexts.size,
      contexts: Array.from(this.activeContexts.values()).map((ctx) => ctx.getDebugInfo()),
    }
  }
}
