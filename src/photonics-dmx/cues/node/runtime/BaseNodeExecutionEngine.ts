/**
 * Shared base for the two node-graph execution engines (NodeExecutionEngine for cues,
 * EffectExecutionEngine for effects). Holds the logic that is identical between them and
 * exposes protected template-method hooks for the genuine behavioral differences:
 *
 * - variable-store model (cue+group stores vs effect-local store): `getVarStore` / `lookupVar`
 * - re-entry semantics (strict vs relaxed): `revisitPolicy` / `shouldSkipVisited`
 * - effect naming (`cueId:nodeId` vs `effect_<defId>_<instanceId>_<nodeId>`): `buildEffectName`,
 *   and action-chain naming (cue inserts `:chain:`): `buildChainEffectName`
 * - blackout dispatch (cue-only, uses sequencer.blackout()): `handleBlackoutAction`
 * - motion-pattern dispatch (cue submits a pattern; effect warns + skips): `handleMotionPatternAction`
 * - blocking-action completion bookkeeping: `onBlockingActionComplete`
 * - pending-callback-effect tracking for isBusy() (effect-only): `markPendingCallbackEffect`/`clearPendingCallbackEffect`
 * - idle vs context-lifecycle callbacks: `continueOrComplete`/`onContextCancelled`/`onCancelFinish`
 * - effect-raiser dispatch (cue-only): `dispatchSpecialNode`
 * - debug logging (cue-only): `debugLog`
 *
 * The shared `executeActionNode` dispatcher lives here; per-engine differences route through the
 * hooks above. The dispatcher is most of the length: one branch per action type, so it stays whole.
 */

import { ILightingController } from '../../../controllers/sequencer/interfaces'
import { DmxLightManager } from '../../../controllers/DmxLightManager'
import {
  ActionNode,
  EventRaiserNode,
  EventListenerNode,
  LogicNode,
  ValueSource,
  VariableDefinition,
  NodeCueMode,
} from '../../types/nodeCueTypes'
import type { Connection } from '../../types/nodeCueTypes'
import type { CueData } from '../../types/cueTypes'
import { runFanOut as runFanOutLoop, computeLedChanges } from './fanOut'
import { AwaitedEffects } from './awaitedEffects'
import type { AudioCueData } from '../../types/audioCueTypes'
import type { Effect } from '../../../types'
import { ExecutionContext } from './ExecutionContext'
import { delayPlaceholderAction, indexEventListeners } from './engineUtils'
import { NodeRuntimeCallbacks, VariableValue } from './executionTypes'
import {
  ActionEffectFactory,
  holdThroughFrame,
  markedEffect,
  ResolvedActionTarget,
  ResolvedColorSetting,
  ResolvedActionTiming,
} from '../compiler/ActionEffectFactory'
import { RevisitPolicy } from './GraphExecutionPolicy'
import {
  resolveNumber,
  getVariableStore,
  resolveLocationGroups,
  resolveLightTarget,
} from './valueResolver'
import { resolveActionColor, resolveActionTiming, resolveActionLayer } from './actionResolver'
import { evaluateLogicNode, LogicNodeEvaluatorContext } from './logicNodeEvaluator'
import { buildSetPositionEffect, resolveSetPosition } from './setPositionSubmission'
import {
  runContextBatch,
  buildActionChain,
  markConsecutiveActionChainTailVisited,
  mapSetColorChainStepsForEffectFactory,
  resolveChainStep,
  tryBuildHomogeneousSetColorChainData,
} from './graphActionHelpers'
import { RENDERER_RECEIVE } from '../../../../shared/ipcChannels'
import type { RuntimeBroadcaster } from '../../../runtime/broadcaster'
import { createLogger } from '../../../../shared/logger'

const log = createLogger('NodeExecutionEngine')

/**
 * Most execution contexts one engine keeps live at once. An event raise without room for a run of
 * every one of its listeners starts none, so listeners that each raise their own event again cannot
 * multiply their runs without bound.
 */
const MAX_LIVE_CONTEXTS = 100

/**
 * Narrow structural view over the fields both `CompiledNodeCue` and `CompiledEffect`
 * expose. The base engine depends only on this; subclasses supply their concrete
 * compiled object through the `compiled` getter.
 */
export interface CompiledGraph {
  definition: { id: string }
  actionMap: Map<string, ActionNode>
  logicMap: Map<string, LogicNode>
  eventRaiserMap: Map<string, EventRaiserNode>
  eventListenerMap: Map<string, EventListenerNode>
  adjacency: Map<string, Connection[]>
}

/** Constructor dependencies shared by both engines. */
export interface BaseEngineDeps {
  sequencer: ILightingController
  lightManager: DmxLightManager
  broadcaster: RuntimeBroadcaster
  variableDefinitions: VariableDefinition[]
  firstSubmissionUsesSetEffectRef?: { use: boolean }
  runtimeCallbacks?: NodeRuntimeCallbacks
  consumeInitialClearPolicy?: () => boolean
  /** Marks every effect the engine submits as drawn over the look (see `Effect.overlay`). */
  overlay?: boolean
  /** The cue every effect the engine submits names as its source (see `Effect.source`). */
  source?: string
}

export abstract class BaseNodeExecutionEngine {
  protected activeContexts: Map<string, ExecutionContext> = new Map()
  protected readonly sequencer: ILightingController
  protected readonly lightManager: DmxLightManager
  protected readonly broadcaster: RuntimeBroadcaster
  protected variableDefinitions: VariableDefinition[]
  /** Effect names and layers submitted via addEffect/addEffectUnblockedNameWithCallback, for cancelAll to remove. */
  protected submittedEffects: Map<string, number> = new Map()
  protected readonly awaitedEffects = new AwaitedEffects((name, layer) =>
    this.sequencer.removeEffect(name, layer),
  )
  /** motion-pattern effect names for cancelAll → removeMotionPattern. */
  protected submittedMotionPatterns: Set<string> = new Set()
  /** Last submitted set-position payload per effect name (idempotency after transition ends). */
  protected setPositionSubmissionFingerprint: Map<string, string> = new Map()
  protected eventListeners: Map<string, EventListenerNode[]> = new Map()
  /** Events whose listeners are being started further up the current call stack. */
  private readonly dispatchingEvents = new Set<string>()
  /** Events already reported as raised again while their listeners ran, so each warns once. */
  private readonly warnedReentrantEvents = new Set<string>()
  /** Whether a raise has been turned away at {@link MAX_LIVE_CONTEXTS}, so it warns once. */
  private warnedContextLimit = false
  /** Listener runs an admitted raise further up the call stack has yet to start. */
  private pendingListenerRuns = 0
  /** When .use is true, the next effect submission must use setEffect (then set .use = false). */
  protected firstSubmissionUsesSetEffectRef?: { use: boolean }
  /** Source of the "first submission uses setEffect" decision when set (CueSession supplies it via GraphExecutionEngine); used in place of {@link firstSubmissionUsesSetEffectRef}. */
  protected readonly consumeInitialClearPolicy?: () => boolean
  protected readonly runtimeCallbacks?: NodeRuntimeCallbacks
  /** Whether this engine's effects draw over the look. */
  protected readonly overlay: boolean
  /** The cue this engine's effects name as their source. */
  protected readonly source?: string

  constructor(deps: BaseEngineDeps) {
    this.sequencer = deps.sequencer
    this.lightManager = deps.lightManager
    this.broadcaster = deps.broadcaster
    this.variableDefinitions = deps.variableDefinitions
    this.firstSubmissionUsesSetEffectRef = deps.firstSubmissionUsesSetEffectRef
    this.runtimeCallbacks = deps.runtimeCallbacks
    this.consumeInitialClearPolicy = deps.consumeInitialClearPolicy
    this.overlay = deps.overlay ?? false
    this.source = deps.source
  }

  // --- Abstract / overridable hooks for the genuine differences ---------------

  /** The concrete compiled graph (cue or effect), viewed structurally. */
  protected abstract get compiled(): CompiledGraph

  /**
   * The domain this run resolves cue data against. A property of the execution rather than of the
   * graph: a cue's is its own, intrinsic from the file it was loaded from, while an effect is
   * family-agnostic and borrows the mode of whichever cue raised it.
   */
  protected abstract get mode(): NodeCueMode

  /** Re-entry policy: 'strict' (cues) skips any visited node; 'relaxed' (effects) lets actions/event-raisers re-enter. */
  protected abstract get revisitPolicy(): RevisitPolicy

  /** cueId used in NODE_EXECUTION payloads (cue: the cueId; effect: the effect definition id). */
  protected abstract getEmitCueId(): string

  /** Track activated/deactivated node ids (cue overrides to flush on cancel; effect no-op). */
  protected trackActivation(_type: 'activated' | 'deactivated', _nodeId: string): void {
    // default: no tracking
  }

  /** Opt-in debug logging (cue overrides with real logging; effect no-op). */
  protected debugLog(_message: string, _data?: unknown): void {
    // default: no-op
  }

  /** Options passed to runContextBatch (cue wires the 'blocked' lifecycle; effect wires per-node error reporting). */
  protected batchOptions(_context: ExecutionContext): {
    onBlocked?: () => void
    onNodeError?: (nodeId: string, error: unknown) => void
  } {
    return {}
  }

  /**
   * After a node has no more downstream targets to run. Default (cue): complete the
   * context if idle. Effect overrides to always re-enter continueExecution so the batch
   * wrapper handles completion.
   */
  protected continueOrComplete(targets: string[], context: ExecutionContext): void {
    if (targets.length > 0) {
      this.continueExecution(targets, context)
    } else if (context.tryComplete()) {
      context.dispose()
    }
  }

  // --- Shared logic -----------------------------------------------------------

  /**
   * The effect as this engine submits it, marked as drawn over the look for an overlay engine and
   * with the cue it comes from.
   */
  private marked(effect: Effect | null): Effect | null {
    return effect && markedEffect(effect, this.overlay, this.source)
  }

  /** Returns whether the next effect submission should use setEffect, and consumes the policy. */
  protected getAndConsumeInitialClearPolicy(): boolean {
    if (this.consumeInitialClearPolicy) {
      return this.consumeInitialClearPolicy()
    }
    const v = this.firstSubmissionUsesSetEffectRef?.use === true
    if (this.firstSubmissionUsesSetEffectRef) {
      this.firstSubmissionUsesSetEffectRef.use = false
    }
    return v
  }

  /**
   * Whether an action with this timing should block downstream graph execution until the
   * effect completes. A `waitForCondition` gates the START of the transition and a
   * `waitUntilCondition` gates its COMPLETION; either means downstream nodes must wait for
   * the gated effect to finish (the completion callback fires only after waitFor + duration
   * + waitUntil have all elapsed).
   */
  protected isBlockingTiming(timing: ResolvedActionTiming): boolean {
    return timing.waitUntilCondition !== 'none' || timing.waitForCondition !== 'none'
  }

  protected runtimeEmit(channel: string, payload: unknown): void {
    if (this.runtimeCallbacks) {
      this.runtimeCallbacks.emit(channel, payload)
    } else {
      this.broadcaster.emit(channel, payload)
    }
  }

  /** Report a runtime error scoped to this graph so the editor can highlight the offending node and
   *  filter the highlight to the open cue/effect (see NodeCueRuntimeErrorPayload). */
  protected emitRuntimeError(nodeId: string, message: string): void {
    this.runtimeEmit(RENDERER_RECEIVE.NODE_CUE_RUNTIME_ERROR, {
      graphId: this.getEmitCueId(),
      nodeId,
      message,
    })
  }

  /**
   * Whether node execution messages go anywhere: always to runtime callbacks, and to the
   * broadcaster only while it wants them.
   */
  protected sendsNodeExecution(): boolean {
    return (
      this.runtimeCallbacks !== undefined ||
      this.broadcaster.wants?.(RENDERER_RECEIVE.NODE_EXECUTION) !== false
    )
  }

  protected emitNodeExecution(type: 'activated' | 'deactivated', nodeId: string): void {
    this.trackActivation(type, nodeId)
    if (!this.sendsNodeExecution()) return
    this.runtimeEmit(RENDERER_RECEIVE.NODE_EXECUTION, {
      type,
      cueId: this.getEmitCueId(),
      nodeId,
      timestamp: Date.now(),
    })
  }

  /** Register all event listeners from the compiled graph into the listener index. */
  protected registerEventListeners(): void {
    this.eventListeners = indexEventListeners(this.compiled.eventListenerMap)
  }

  /** Decide whether to skip a node that has already been visited in this context. */
  protected shouldSkipVisited(nodeId: string, context: ExecutionContext): boolean {
    if (!context.hasVisited(nodeId)) return false
    if (this.revisitPolicy === 'strict') return true
    // relaxed: actions and event-raisers may re-enter (blocking handles flow), others skip. A node
    // still running further up the stack is skipped too, as reaching it again means a loop in
    // which nothing waited.
    const isAction = this.compiled.actionMap.has(nodeId)
    const isEventRaiser = this.compiled.eventRaiserMap.has(nodeId)
    return !(isAction || isEventRaiser) || context.isDispatching(nodeId)
  }

  /**
   * Continue execution to the next nodes.
   *
   * Wraps the dispatch loop with beginBatch/endBatch so that a dead-end branch
   * encountered partway through the batch cannot prematurely dispose the context
   * before sibling branches have had a chance to register blocking nodes (e.g. delays).
   */
  protected continueExecution(nodeIds: string[], context: ExecutionContext): void {
    runContextBatch(
      context,
      nodeIds,
      (nodeId) => this.executeNode(nodeId, context),
      this.batchOptions(context),
    )
  }

  /** Get the next nodes after the current node and continue execution. */
  protected continueToNextNodes(nodeId: string, context: ExecutionContext): void {
    const { adjacency } = this.compiled
    const outgoing = adjacency.get(nodeId) ?? []
    const nextNodes = outgoing.map((conn) => conn.to)
    this.continueOrComplete(nextNodes, context)
  }

  /**
   * Execute a single node within a context. Dispatches by node type, honoring the
   * re-entry policy. Type-specific execution is implemented by subclasses.
   */
  protected executeNode(nodeId: string, context: ExecutionContext): void {
    if (this.shouldSkipVisited(nodeId, context)) {
      this.debugLog(`skip visited nodeId=${nodeId} ctx=${context.id}`)
      return
    }
    context.markVisited(nodeId)
    context.beginDispatch(nodeId)
    try {
      this.dispatchNode(nodeId, context)
    } finally {
      context.endDispatch(nodeId)
    }
  }

  /** Run one node by its type, once {@link executeNode} has let it through. */
  private dispatchNode(nodeId: string, context: ExecutionContext): void {
    this.emitNodeExecution('activated', nodeId)

    const actionNode = this.compiled.actionMap.get(nodeId)
    if (actionNode) {
      this.debugLog(`exec action nodeId=${nodeId} ctx=${context.id}`, {
        effectType: actionNode.effectType,
        target: actionNode.target,
        color: actionNode.color,
        timing: actionNode.timing,
        layer: actionNode.layer,
      })
      this.executeActionNode(actionNode, context)
      return
    }

    const logicNode = this.compiled.logicMap.get(nodeId)
    if (logicNode) {
      this.logLogicNode(logicNode, context)
      this.executeLogicNode(logicNode, context)
      return
    }

    const eventRaiserNode = this.compiled.eventRaiserMap.get(nodeId)
    if (eventRaiserNode) {
      this.debugLog(`exec event-raiser nodeId=${nodeId} ctx=${context.id}`, {
        eventName: eventRaiserNode.eventName,
      })
      this.executeEventRaiserNode(eventRaiserNode, context)
      return
    }

    // Engine-specific node kinds (cue: effect-raiser; effect: event-listener).
    if (this.dispatchSpecialNode(nodeId, context)) {
      return
    }

    // Unknown node type - skip and continue (cue) or drop (effect).
    log.warn(`Unknown node type for node ${nodeId}`)
    this.onUnknownNode(nodeId, context)
  }

  /** Optional rich debug logging for a logic node before it executes (cue overrides). */
  protected logLogicNode(_logicNode: LogicNode, _context: ExecutionContext): void {
    // default: no-op
  }

  /**
   * Dispatch engine-specific node kinds not handled by the shared dispatcher.
   * Returns true if the node was handled. Cue: effect-raiser. Effect: event-listener (no-op).
   */
  protected dispatchSpecialNode(_nodeId: string, _context: ExecutionContext): boolean {
    return false
  }

  /** Handle an unknown node after the warning (cue continues to next nodes; effect drops). */
  protected onUnknownNode(_nodeId: string, _context: ExecutionContext): void {
    // default: no-op
  }

  /**
   * Complete a blocking action/delay. Default (cue): completeAction lets the context's
   * onNodeComplete callback advance the phase and continue. Effect overrides to advance
   * and continue inline (its contexts have no onNodeComplete callback).
   */
  protected onBlockingActionComplete(
    nodeId: string,
    context: ExecutionContext,
    cancelled = false,
  ): void {
    if (cancelled) {
      // The effect was force-cleared (cue switch) or displaced by a newer submission: release the
      // active action so the context can complete, but do NOT advance the graph, since the run is
      // being replaced rather than stepped forward. A context with nothing left in flight is
      // finished here, otherwise it and its state machine are held for the life of the engine.
      context.completeActionSilent(nodeId)
      if (context.tryComplete()) {
        context.dispose()
      }
      return
    }
    context.completeAction(nodeId)
  }

  /**
   * Build the stable effect name for an action submission.
   * Cue: `${cueId}:${nodeId}`; effect: `effect_${defId}_${instanceId}_${nodeId}`.
   * Inside a for-each body the context's iteration key is appended for unique per-pass names.
   */
  protected abstract buildEffectName(actionNodeId: string, iterKey?: string): string

  /**
   * Build the stable effect name for a composed action-chain submission.
   * Cue inserts a `:chain:` infix off the first node id; effect uses a `_chain_` infix. Default
   * delegates to {@link buildEffectName} (kept overridable so subclasses control the infix).
   */
  protected buildChainEffectName(firstActionNodeId: string, iterKey?: string): string {
    return this.buildEffectName(firstActionNodeId, iterKey)
  }

  /**
   * Handle a blackout action (cue-only: uses sequencer.blackout() directly). Returns true when
   * handled so the shared dispatcher returns early. Default (effect): not handled.
   */
  protected handleBlackoutAction(_actionNode: ActionNode, _context: ExecutionContext): boolean {
    return false
  }

  /**
   * Handle a motion-pattern action. Cue submits/updates a motion pattern on the sequencer;
   * effect logs a warning and skips. Returns true when handled so the shared dispatcher returns early.
   */
  protected abstract handleMotionPatternAction(
    actionNode: ActionNode,
    context: ExecutionContext,
  ): boolean

  /**
   * Track an effect name submitted with a completion callback so isBusy() can report pending work.
   * Effect-only; cue is a no-op.
   */
  protected markPendingCallbackEffect(_effectName: string): void {
    // default: no-op
  }

  /** Clear a tracked pending-callback effect (see {@link markPendingCallbackEffect}). Effect-only. */
  protected clearPendingCallbackEffect(_effectName: string): void {
    // default: no-op
  }

  /** A blocking effect was displaced or cleared before it finished. Effect-only. */
  protected onBlockingEffectCancelled(_effect: Effect): void {
    // default: no-op
  }

  /**
   * Look up a variable in the context's stores, cue-level, then group-level, then cross-group. An
   * effect keeps its variables in the cue-level store and has empty shared stores.
   */
  protected lookupVar(varName: string, context: ExecutionContext): VariableValue | undefined {
    return context.readVariable(varName)
  }

  /**
   * Execute a delay node: block until the delay elapses, then complete like a blocking action.
   */
  protected executeDelayNode(
    delayNode: LogicNode & { logicType: 'delay'; delayTime: ValueSource },
    context: ExecutionContext,
  ): void {
    const nodeId = delayNode.id
    try {
      const delayMs = resolveNumber(delayNode.delayTime, context)
      this.debugLog(`exec delay nodeId=${nodeId} ctx=${context.id}`, { delayMs })

      // Registered as active so the delay blocks the nodes after it until it fires.
      context.registerActiveAction(nodeId, delayPlaceholderAction(nodeId))

      context.startTimer(() => {
        // Guard on isActionActive: other blocking nodes (e.g. from a for-each-light body)
        // can advance the execution phase while the delay waits.
        if (context.isActionActive(nodeId)) {
          this.debugLog(`delay complete nodeId=${nodeId} ctx=${context.id}`)
          this.emitNodeExecution('deactivated', nodeId)
          this.onBlockingActionComplete(nodeId, context)
        }
      }, delayMs)
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      this.emitRuntimeError(nodeId, msg)
      log.error(`Error executing delay node ${nodeId}:`, error)
      this.emitNodeExecution('deactivated', nodeId)
    }
  }

  /** Resolve the var store that owns a given variable (by declared scope, or effect-local). */
  protected getVarStore(varName: string, context: ExecutionContext): Map<string, VariableValue> {
    return getVariableStore(
      varName,
      this.variableDefinitions,
      context.cueLevelVarStore,
      context.groupLevelVarStore,
      context.crossGroupVarStore,
    )
  }

  /** Resolve the for-each-light group size (effect supports batching; cue is always 1). */
  protected resolveForEachGroupSize(
    _logicNode: LogicNode & { logicType: 'for-each-light' },
    _context: ExecutionContext,
  ): number {
    return 1
  }

  /**
   * Reachable body-node set per fan-out node, keyed by node id. The compiled graph is immutable after
   * construction (the engine is rebuilt when a cue is edited), so the set for a given node never changes
   * and this memo saves a graph walk on every frame a fan-out node runs. Treat the value as read-only.
   */
  private fanOutBodyNodeIds = new Map<string, ReadonlySet<string>>()

  /**
   * Fan-out driver for the iteration nodes (for-each-light, led-changed). Delegates to
   * {@link runFanOutLoop}, which owns the loop protocol. The body-set memo stays on the engine
   * because the compiled graph it keys off is engine-owned.
   */
  protected runFanOut(
    nodeId: string,
    context: ExecutionContext,
    iterationCount: number,
    seedIteration: (i: number) => number,
  ): void {
    runFanOutLoop(nodeId, context, iterationCount, seedIteration, {
      adjacency: this.compiled.adjacency,
      bodyCache: this.fanOutBodyNodeIds,
      continueExecution: (targets, ctx) => this.continueExecution(targets, ctx),
      continueOrComplete: (targets, ctx) => this.continueOrComplete(targets, ctx),
      emitDeactivated: (id) => this.emitNodeExecution('deactivated', id),
    })
  }

  /**
   * Execute a for-each-light node by eagerly iterating the source light-array, running the
   * body for each light (or group of `groupSize` lights), then continuing the 'done' branch.
   */
  protected executeForEachLight(
    logicNode: LogicNode & { logicType: 'for-each-light' },
    context: ExecutionContext,
  ): void {
    const nodeId = logicNode.id

    const sourceVar = this.getVarStore(logicNode.sourceVariable, context).get(
      logicNode.sourceVariable,
    )
    if (!sourceVar || sourceVar.type !== 'light-array') {
      // Bad source: skip the body and continue the done branch (this guard keeps its own emit-after-continue
      // order, distinct from runFanOut's teardown, so leave it here rather than fold it into the helper).
      const doneTargets = (this.compiled.adjacency.get(nodeId) ?? [])
        .filter((e) => e.fromPort === 'done')
        .map((e) => e.to)
      this.debugLog(
        `for-each-light ${nodeId}: source "${logicNode.sourceVariable}" is not a light-array`,
        { sourceVar: sourceVar ?? null },
      )
      context.markVisited(nodeId)
      this.continueOrComplete(doneTargets, context)
      this.emitNodeExecution('deactivated', nodeId)
      return
    }

    const lightsArray = sourceVar.value
    const rawLength = lightsArray.length

    const groupSize = this.resolveForEachGroupSize(logicNode, context)
    const length = groupSize > 1 ? Math.floor(rawLength / groupSize) : rawLength

    this.runFanOut(nodeId, context, length, (i) => {
      const currentLightArray =
        groupSize > 1
          ? lightsArray.slice(i * groupSize, (i + 1) * groupSize)
          : lightsArray[i]
            ? [lightsArray[i]]
            : []
      this.getVarStore(logicNode.currentLightVariable, context).set(
        logicNode.currentLightVariable,
        { type: 'light-array', value: currentLightArray },
      )
      this.getVarStore(logicNode.currentIndexVariable, context).set(
        logicNode.currentIndexVariable,
        { type: 'number', value: i },
      )
      return i
    })
  }

  /**
   * Execute a led-changed node: diff the current frame's StageKit LED banks against the previous frame,
   * then run the `each` body once per position whose colour changed (seeding its index / new colour /
   * edge), and finally the `done` branch. Mirrors {@link executeForEachLight}: the per-firing iteration
   * index is the LED POSITION (0..7), so each position's action gets a stable `${cueId}:${nodeId}:${pos}`
   * effect name, so re-firing a position (colour change or clear) overwrites its own effect rather than
   * stacking a new one. Positions are edge-detected, so an unchanged frame runs zero bodies.
   */
  protected executeLedChanged(
    logicNode: LogicNode & { logicType: 'led-changed' },
    context: ExecutionContext,
  ): void {
    const nodeId = logicNode.id
    const changed = computeLedChanges(context.cueData)

    // Iteration index = LED position, so each cell's effect name is stable across frames.
    this.runFanOut(nodeId, context, changed.length, (i) => {
      const { index, edge, color } = changed[i]
      this.getVarStore(logicNode.assignIndex, context).set(logicNode.assignIndex, {
        type: 'number',
        value: index,
      })
      if (logicNode.assignColor) {
        this.getVarStore(logicNode.assignColor, context).set(logicNode.assignColor, {
          type: 'string',
          value: color,
        })
      }
      if (logicNode.assignEdge) {
        this.getVarStore(logicNode.assignEdge, context).set(logicNode.assignEdge, {
          type: 'string',
          value: edge,
        })
      }
      return index
    })
  }

  /**
   * Stops the effect one of this graph's effect raisers has running, for a `stop-effect` node. A
   * graph that raises no effects has none.
   */
  protected get raisedEffectStopper(): ((raiserId: string) => void) | undefined {
    return undefined
  }

  /**
   * Hook run after a (non-delay, non-for-each) logic node is evaluated. Cue re-marks the
   * node visited (harmless under strict); effect leaves it unmarked so relaxed re-entry works.
   */
  protected afterLogicEval(_nodeId: string, _context: ExecutionContext): void {
    // default: no-op
  }

  /**
   * Execute a logic node: delay/for-each-light are handled specially; all others evaluate
   * immediately and continue to their next nodes.
   */
  protected executeLogicNode(logicNode: LogicNode, context: ExecutionContext): void {
    const nodeId = logicNode.id
    try {
      if (logicNode.logicType === 'delay') {
        this.executeDelayNode(logicNode, context)
        return
      }
      if (logicNode.logicType === 'for-each-light') {
        this.executeForEachLight(logicNode, context)
        return
      }
      if (logicNode.logicType === 'led-changed') {
        this.executeLedChanged(logicNode, context)
        return
      }

      const { adjacency } = this.compiled
      const edges = adjacency.get(nodeId) ?? []

      const evaluatorContext: LogicNodeEvaluatorContext = {
        cueId: this.getEmitCueId(),
        mode: this.mode,
        lightManager: this.lightManager,
        flashTiming: this.sequencer,
        cueLevelVarStore: context.cueLevelVarStore,
        groupLevelVarStore: context.groupLevelVarStore,
        variableDefinitions: this.variableDefinitions,
        executeNode: (nextNodeId: string, ctx: ExecutionContext) =>
          this.executeNode(nextNodeId, ctx),
        debugOutput: (channel: string, payload: unknown) => this.runtimeEmit(channel, payload),
        stopRaisedEffect: this.raisedEffectStopper,
      }

      const nextNodes = evaluateLogicNode(logicNode, nodeId, edges, context, evaluatorContext)

      this.afterLogicEval(nodeId, context)

      // Logic nodes execute immediately - continue to next nodes without waiting.
      this.continueOrComplete(nextNodes, context)
      this.emitNodeExecution('deactivated', nodeId)
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      this.emitRuntimeError(nodeId, msg)
      log.error(`Error executing logic node ${nodeId}:`, error)
      this.emitNodeExecution('deactivated', nodeId)
    }
  }

  /**
   * Execute an event raiser node: fire all registered listeners, then continue immediately
   * (non-blocking). An event raised while its own listeners are still running further up the stack
   * is dropped, as nothing between them waited.
   */
  protected executeEventRaiserNode(raiserNode: EventRaiserNode, context: ExecutionContext): void {
    try {
      const { eventName } = raiserNode
      if (!eventName) {
        log.warn(`Event raiser ${raiserNode.id} has no event selected, skipping`)
        this.continueToNextNodes(raiserNode.id, context)
        return
      }

      if (this.dispatchingEvents.has(eventName)) {
        if (!this.warnedReentrantEvents.has(eventName)) {
          this.warnedReentrantEvents.add(eventName)
          log.warn(
            `Event raiser ${raiserNode.id} raised '${eventName}' while its listeners were still running, with nothing between them that waited. Dropped it.`,
          )
        }
      } else {
        const listeners = this.eventListeners.get(eventName) ?? []
        this.dispatchingEvents.add(eventName)
        let unstarted = 0
        try {
          if (this.admitsListenerRuns(raiserNode.id, eventName, listeners.length)) {
            unstarted = listeners.length
            this.pendingListenerRuns += unstarted
            for (const listener of listeners) {
              unstarted--
              this.pendingListenerRuns--
              this.startListenerExecution(listener, this.listenerCueData(context))
            }
          }
        } finally {
          this.pendingListenerRuns -= unstarted
          this.dispatchingEvents.delete(eventName)
        }
      }

      this.emitNodeExecution('deactivated', raiserNode.id)
      this.continueToNextNodes(raiserNode.id, context)
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      this.emitRuntimeError(raiserNode.id, msg)
      log.error(`Error executing event raiser node ${raiserNode.id}:`, error)
      this.emitNodeExecution('deactivated', raiserNode.id)
    }
  }

  /**
   * Whether a raise may start a run for every one of its listeners, which it may while they fit
   * within {@link MAX_LIVE_CONTEXTS} beside the live contexts and the runs admitted raises have yet
   * to start. The first raise this engine turns away logs a warning.
   */
  protected admitsListenerRuns(raiserId: string, eventName: string, runs: number): boolean {
    if (this.activeContexts.size + this.pendingListenerRuns + runs <= MAX_LIVE_CONTEXTS) return true
    if (!this.warnedContextLimit) {
      this.warnedContextLimit = true
      log.warn(
        `'${this.getEmitCueId()}' has ${MAX_LIVE_CONTEXTS} runs live, so event raiser ${raiserId} started no run for '${eventName}'. Raises start runs again as live ones end.`,
      )
    }
    return false
  }

  /** Which cue data a fired listener's context should run with (cue: the running context's; effect: the caller's). */
  protected listenerCueData(context: ExecutionContext): CueData | AudioCueData {
    return context.cueData
  }

  /**
   * Cancel all active executions (called on cue/effect stop).
   * @param skipEffectRemoval When true, leave submitted effects on the sequencer so the next
   * cue's setEffect can transition from them instead of from black.
   */
  public cancelAll(skipEffectRemoval = false): void {
    this.onCancelStart(skipEffectRemoval)
    this.cancelContexts()

    // Remove callbacks but optionally keep effects on the sequencer.
    for (const [name, layer] of this.submittedEffects) {
      this.sequencer.removeEffectCallback(name)
      if (!skipEffectRemoval) {
        this.sequencer.removeEffect(name, layer)
      }
    }
    this.submittedEffects.clear()
    this.awaitedEffects.clear(!skipEffectRemoval)

    for (const name of this.submittedMotionPatterns) {
      if (!skipEffectRemoval) {
        this.sequencer.removeMotionPattern(name)
      }
    }
    this.submittedMotionPatterns.clear()
    this.setPositionSubmissionFingerprint.clear()

    this.onCancelFinish(skipEffectRemoval)
  }

  /**
   * Cancel the runs started from these events, with the raised effects they are held on, and call
   * `startAgain`, which starts the replacing run and calls `ended` once it has ended. The waited-on
   * effects and the looks the raised effects left stay up until then. The replacing run takes over
   * one it submits again through the sequencer's update, going on from the look it shows, and the
   * rest are removed when it ends, releasing waiters with `cancelled = true`. Effects the runs
   * submitted without waiting stay up.
   */
  public restartEventRuns(eventNodeIds: string[], startAgain: (ended: () => void) => void): void {
    const runs = new Set(
      [...this.activeContexts.values()]
        .filter((c) => eventNodeIds.includes(c.eventNode.id))
        .map((c) => c.id),
    )
    const cancel = (): Map<string, number> => {
      for (const eventNodeId of eventNodeIds) this.cancelContexts(eventNodeId)
      return this.releaseRaisedEffects(runs)
    }
    this.awaitedEffects.restart(runs, eventNodeIds, cancel, startAgain)
  }

  /**
   * Cancel the running contexts, or only those started from `eventNodeId`. Their effects stay up
   * on the sequencer, and cancelAll removes them itself.
   */
  private cancelContexts(eventNodeId?: string): void {
    for (const [contextId, context] of this.activeContexts) {
      if (eventNodeId !== undefined && context.eventNode.id !== eventNodeId) continue
      this.onContextCancelled(contextId)
      context.dispose()
      this.activeContexts.delete(contextId)
    }
  }

  /** Cancel the raised effects holding these contexts open, returning what they leave showing. */
  protected releaseRaisedEffects(_contextIds: ReadonlySet<string>): Map<string, number> {
    return new Map()
  }

  /** Cancellation pre-step (cue flushes pending node activations). */
  protected onCancelStart(_skipEffectRemoval: boolean): void {
    // default: no-op
  }

  /** Per-context cancellation side effect (cue fires the 'cancelled' lifecycle event). */
  protected onContextCancelled(_contextId: string): void {
    // default: no-op
  }

  /** Cancellation post-step (cue cancels nested effect engines; effect clears idle state). */
  protected onCancelFinish(_skipEffectRemoval: boolean): void {
    // default: no-op
  }

  /**
   * Execute an action node: create the effect(s) and submit to the sequencer.
   * Four branches: blackout dispatch (cue-only) → set-position → motion-pattern dispatch →
   * single set-color submit / action-chain composition. Blocking actions defer downstream
   * execution until their completion callback fires.
   */
  protected executeActionNode(actionNode: ActionNode, context: ExecutionContext): void {
    try {
      // Blackout is handled specially by the cue engine (sequencer.blackout()); effect inherits no-op.
      if (this.handleBlackoutAction(actionNode, context)) {
        return
      }

      if (actionNode.effectType === 'set-position') {
        this.executeSetPositionAction(actionNode, context)
        return
      }

      // Motion-pattern: cue submits a real pattern; effect warns + skips.
      if (actionNode.effectType === 'motion-pattern') {
        if (this.handleMotionPatternAction(actionNode, context)) {
          return
        }
      }

      // Resolve target
      const resolvedTarget: ResolvedActionTarget = {
        groups: resolveLocationGroups(actionNode.target.groups, context),
        filter: resolveLightTarget(actionNode.target.filter, context),
      }

      if (!actionNode.color) {
        log.warn(`Action ${actionNode.id} (${actionNode.effectType}) is missing color`)
        this.continueToNextNodes(actionNode.id, context)
        return
      }

      const resolvedColor = resolveActionColor(actionNode.color, context)
      const resolvedTiming = resolveActionTiming(actionNode.timing, context)
      const resolvedLayer = resolveActionLayer(actionNode.layer, context)

      /**
       * Action chaining / pre-queueing
       * -----------------------------
       * When we have a simple linear chain of action nodes (action -> action -> ...),
       * we want those transitions to run back-to-back on the sequencer without the
       * layer being cleared between actions.
       *
       * If we wait for action A to fully complete before submitting action B, there can
       * be a visible "flash" of lower layers between them (e.g. base blue showing between
       * red and yellow). By submitting action B while action A is still active, the
       * sequencer queues it and preserves layer state, allowing smooth fades.
       */
      const actionChain = buildActionChain(
        actionNode,
        this.compiled.adjacency,
        this.compiled.actionMap,
      )

      const resolvedAction = {
        ...actionNode,
        target: resolvedTarget,
        color: resolvedColor,
        timing: resolvedTiming,
        layer: resolvedLayer,
      } as ActionNode & {
        target: ResolvedActionTarget
        color: ResolvedColorSetting
        timing: ResolvedActionTiming
        layer: number
      }

      const lights = ActionEffectFactory.resolveLights(
        this.lightManager,
        actionNode.target, // Pass the ORIGINAL target with ValueSource intact
        context.unknownValues,
        (varName: string) => this.lookupVar(varName, context),
      )

      // Log resolved lights + any variable target (cue-only; debugLog is a no-op for effects).
      if (actionNode.target?.groups?.source === 'variable') {
        const varName = actionNode.target.groups.name
        this.debugLog(`action target groups from var=$${varName} ctx=${context.id}`, {
          varValue: this.lookupVar(varName, context),
          resolvedLightsCount: lights?.length ?? 0,
          resolvedLights: (lights ?? []).map((l) => ({ id: l.id, position: l.position })),
        })
      } else {
        this.debugLog(`action resolved lights ctx=${context.id}`, {
          resolvedLightsCount: lights?.length ?? 0,
          resolvedLights: (lights ?? []).map((l) => ({ id: l.id, position: l.position })),
        })
      }

      if (!lights || lights.length === 0) {
        // No lights to target, continue immediately
        this.debugLog(`action skipped (no lights) nodeId=${actionNode.id} ctx=${context.id}`)
        this.continueToNextNodes(actionNode.id, context)
        return
      }

      const submitSingleAction = (): void => {
        const effect = this.marked(
          ActionEffectFactory.buildEffect({
            action: resolvedAction,
            lights,
            waitCondition: undefined,
            waitTime: 0,
            resolvedTarget,
            resolvedColor,
            resolvedTiming,
            resolvedLayer,
          }),
        )

        if (!effect) {
          // Failed to build effect, continue immediately
          this.continueToNextNodes(actionNode.id, context)
          return
        }

        // Stable effect name so repeated submissions (e.g. cue-called) queue in the sequencer.
        // Inside a for-each body, the iteration key gives each pass its own effect name.
        const effectName = this.buildEffectName(actionNode.id, context.getForEachIterationKey())

        this.debugLog(`submit effect nodeId=${actionNode.id} ctx=${context.id}`, {
          effectName,
          layer: resolvedLayer,
          timing: resolvedTiming,
          color: resolvedColor,
        })

        const shouldBlock = this.isBlockingTiming(resolvedTiming)
        const useSetEffect = this.getAndConsumeInitialClearPolicy()

        if (shouldBlock) {
          context.registerActiveAction(actionNode.id, actionNode)
          this.submitBlockingEffect(
            context,
            effectName,
            resolvedLayer,
            effect,
            useSetEffect,
            (cancelled) => {
              this.emitNodeExecution('deactivated', actionNode.id)
              this.onBlockingActionComplete(actionNode.id, context, cancelled)
            },
          )
        } else {
          this.submittedEffects.set(effectName, resolvedLayer)
          const takingOver = this.awaitedEffects.claim(effectName)
          const look =
            context.frameHoldMs === undefined
              ? effect
              : holdThroughFrame(effect, context.frameHoldMs)
          if (useSetEffect) {
            this.sequencer.setEffectUnblockedName(effectName, look)
          } else if (context.frameHoldMs !== undefined) {
            // A look the next audio frame replaces takes its slot at once.
            this.sequencer.replaceEffect(effectName, look)
          } else if (takingOver) {
            this.sequencer.updateEffect(effectName, look)
          } else {
            this.sequencer.addEffect(effectName, look)
          }
          this.emitNodeExecution('deactivated', actionNode.id)
          this.continueToNextNodes(actionNode.id, context)
        }
      }

      // If we're not actually chaining anything, fall back to single-action behavior.
      if (actionChain.length === 1) {
        submitSingleAction()
        return
      }

      const chainData = tryBuildHomogeneousSetColorChainData(actionChain, (a) =>
        resolveChainStep(a, context, this.lightManager, (varName: string) =>
          this.lookupVar(varName, context),
        ),
      )

      if (!chainData) {
        submitSingleAction()
        return
      }

      const chainEffectName = this.buildChainEffectName(
        actionChain[0].id,
        context.getForEachIterationKey(),
      )
      this.debugLog(`submit action-chain ctx=${context.id}`, {
        effectName: chainEffectName,
        layer: chainData.baseLayer,
        actions: actionChain.map((a) => ({ id: a.id, effectType: a.effectType })),
      })

      markConsecutiveActionChainTailVisited(context, actionChain, (nodeId) =>
        this.emitNodeExecution('activated', nodeId),
      )

      const composedEffect = this.marked(
        ActionEffectFactory.buildEffectChain(
          mapSetColorChainStepsForEffectFactory(
            chainData.steps,
            chainData.baseLights,
            chainData.baseLayer,
          ),
        ),
      )

      if (!composedEffect) {
        submitSingleAction()
        return
      }

      this.debugLog(`submit composed action-chain ctx=${context.id}`, {
        effectName: chainEffectName,
        layer: chainData.baseLayer,
        transitions: composedEffect.transitions.map((t) => ({
          waitForCondition: t.waitForCondition,
          waitForTime: t.waitForTime,
          duration: t.transform.duration,
          waitUntilCondition: t.waitUntilCondition,
          waitUntilTime: t.waitUntilTime,
        })),
      })

      const chainHasBlockingStep = chainData.steps.some((step) =>
        this.isBlockingTiming(step.resolvedTiming),
      )
      const lastChainNode = actionChain[actionChain.length - 1]

      const useSetEffectChain = this.getAndConsumeInitialClearPolicy()
      if (chainHasBlockingStep) {
        context.registerActiveAction(lastChainNode.id, lastChainNode)
        this.submitBlockingEffect(
          context,
          chainEffectName,
          chainData.baseLayer,
          composedEffect,
          useSetEffectChain,
          (cancelled) => {
            for (const a of actionChain) {
              this.emitNodeExecution('deactivated', a.id)
            }
            this.onBlockingActionComplete(lastChainNode.id, context, cancelled)
          },
        )
      } else {
        this.submittedEffects.set(chainEffectName, chainData.baseLayer)
        const takingOver = this.awaitedEffects.claim(chainEffectName)
        if (useSetEffectChain) {
          this.sequencer.setEffectUnblockedName(chainEffectName, composedEffect)
        } else if (takingOver) {
          this.sequencer.updateEffect(chainEffectName, composedEffect)
        } else {
          this.sequencer.addEffectUnblockedName(chainEffectName, composedEffect)
        }
        for (const a of actionChain) {
          this.emitNodeExecution('deactivated', a.id)
        }
        this.continueToNextNodes(lastChainNode.id, context)
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      this.emitRuntimeError(actionNode.id, msg)
      log.error(`Error executing action node ${actionNode.id}:`, error)
      this.emitNodeExecution('deactivated', actionNode.id)
    }
  }

  /**
   * Execute a set-position action: resolve the position transform and submit it as a
   * state-target effect (immediate replace when non-blocking, callback-gated when blocking).
   */
  protected executeSetPositionAction(actionNode: ActionNode, context: ExecutionContext): void {
    const resolved = resolveSetPosition(actionNode, context, this.lightManager, (varName) =>
      this.lookupVar(varName, context),
    )
    if (resolved === 'no-position')
      log.warn(`set-position action ${actionNode.id} is missing position`)
    if (typeof resolved === 'string') {
      this.continueToNextNodes(actionNode.id, context)
      return
    }
    const { layer: resolvedLayer, timing: resolvedTiming, fingerprint: positionFp } = resolved

    const effectName = this.buildEffectName(actionNode.id, context.getForEachIterationKey())
    if (this.setPositionSubmissionFingerprint.get(effectName) === positionFp) {
      this.emitNodeExecution('deactivated', actionNode.id)
      this.continueToNextNodes(actionNode.id, context)
      return
    }

    const effect = this.marked(buildSetPositionEffect(resolved))
    if (!effect) {
      log.warn(`Failed to create set-position effect for action ${actionNode.id}`)
      this.emitNodeExecution('deactivated', actionNode.id)
      this.continueToNextNodes(actionNode.id, context)
      return
    }

    const shouldBlock = this.isBlockingTiming(resolvedTiming)
    const useSetEffect = this.getAndConsumeInitialClearPolicy()
    // Each move below replaces a running move of this name, taking over one a restarted run left.
    this.awaitedEffects.claim(effectName)

    if (shouldBlock) {
      let accepted = true
      const settle = (cancelled: boolean): void => {
        // A refused, displaced or cancelled move never reached its target, so it must not record
        // one. The fingerprint means "the position this light was last moved to and settled at".
        if (accepted && !cancelled) {
          this.setPositionSubmissionFingerprint.set(effectName, positionFp)
        }
        this.emitNodeExecution('deactivated', actionNode.id)
        this.onBlockingActionComplete(actionNode.id, context, cancelled)
      }
      const callback = (cancelled = false): void => {
        if (cancelled) this.onBlockingEffectCancelled(effect)
        this.clearPendingCallbackEffect(effectName)
        this.submittedEffects.delete(effectName)
        settle(cancelled)
      }
      if (useSetEffect) {
        context.registerActiveAction(actionNode.id, actionNode)
        accepted = this.submitBlockingEffect(
          context,
          effectName,
          resolvedLayer,
          effect,
          true,
          settle,
        )
      } else {
        // The submission replaces any in-flight move of this name, and the sequencer cancel-fires
        // the displaced callback during the call. The records below are therefore written after it
        // returns, so that callback sees the state its own submission wrote rather than this one's.
        const accepted = this.sequencer.replaceEffectWithCallback(effectName, effect, callback)
        context.registerActiveAction(actionNode.id, actionNode)
        if (!accepted) {
          // A refused move settles on the context's next timer tick, as submitBlockingEffect does,
          // without recording a position it never reached.
          context.startTimer(() => {
            this.emitNodeExecution('deactivated', actionNode.id)
            this.onBlockingActionComplete(actionNode.id, context)
          }, 0)
          return
        }
        this.markPendingCallbackEffect(effectName)
        this.submittedEffects.set(effectName, resolvedLayer)
        // This light is moving again, so the last settled position no longer describes it.
        this.setPositionSubmissionFingerprint.delete(effectName)
      }
    } else {
      this.submittedEffects.set(effectName, resolvedLayer)
      // set-position is a state-target effect: each new resolved position
      // must take effect immediately. Queueing behind a stale in-flight
      // transition would desynchronise per-light motion across beats.
      const applied = useSetEffect
        ? this.sequencer.setEffectUnblockedName(effectName, effect)
        : this.sequencer.replaceEffect(effectName, effect)
      if (applied) {
        this.setPositionSubmissionFingerprint.set(effectName, positionFp)
      }
      this.emitNodeExecution('deactivated', actionNode.id)
      this.continueToNextNodes(actionNode.id, context)
    }
  }

  /**
   * Submit an effect whose completion gates the nodes after it, and call `settle` when it ends. The
   * records cancelAll removes it by, and the pending mark isBusy reads, are written once the
   * sequencer accepts it, so a refusal leaves a run already holding the name alone. A refusal
   * settles on the context's next timer tick, so a loop refused through a timed blackout is paced
   * by the event loop and lets the blackout end.
   * @returns Whether the sequencer accepted the effect
   */
  private submitBlockingEffect(
    context: ExecutionContext,
    name: string,
    layer: number,
    effect: Effect,
    useSetEffect: boolean,
    settle: (cancelled: boolean) => void,
  ): boolean {
    const onComplete = (cancelled = false): void => {
      if (cancelled) this.onBlockingEffectCancelled(effect)
      this.clearPendingCallbackEffect(name)
      this.submittedEffects.delete(name)
      this.awaitedEffects.settle(context.id, name)
      settle(cancelled)
    }
    const takingOver = this.awaitedEffects.claim(name)
    let accepted: boolean
    if (useSetEffect) {
      accepted = this.sequencer.setEffectUnblockedNameWithCallback(name, effect, onComplete)
    } else if (takingOver) {
      accepted = this.sequencer.updateEffectWithCallback(name, effect, onComplete)
    } else {
      accepted = this.sequencer.addEffectUnblockedNameWithCallback(name, effect, onComplete)
    }
    if (!accepted) {
      context.startTimer(() => settle(false), 0)
      return false
    }
    this.markPendingCallbackEffect(name)
    this.submittedEffects.set(name, layer)
    this.awaitedEffects.add(context.id, name, layer)
    return true
  }

  protected abstract startListenerExecution(
    listenerNode: EventListenerNode,
    cueData: CueData | AudioCueData,
  ): void
}
