/**
 * Execution state for a single event chain.
 * Tracks progress through the node graph for one event execution.
 */

import {
  ActionNode,
  BaseEventNode,
  EffectEventListenerNode,
  EffectRaiserNode,
  EventListenerNode,
} from '../../types/nodeCueTypes'
import { CueData } from '../../types/cueTypes'
import { AudioCueData } from '../../types/audioCueTypes'
import { VariableValue, NodeCompletionCallback, ContextCompletionCallback } from './executionTypes'
import { monotonicNowMs } from '../../../../shared/time'
import { clampTimerDelayMs } from './engineUtils'
import type { UnknownValueWarnings } from './valueResolver'

/**
 * A node that can hold the context open while it waits: an action (or the dummy one a delay
 * registers), or an effect raiser waiting for the effect it raised to go idle.
 */
export type BlockingNode = ActionNode | EffectRaiserNode

/** The node a chain starts from: an event, or a listener run by a raised event. */
export type ContextStartNode = BaseEventNode | EventListenerNode | EffectEventListenerNode

export class ExecutionContext {
  public readonly id: string
  public readonly eventNode: ContextStartNode
  public readonly startTime: number

  private visitedNodes: Map<string, number> = new Map() // nodeId -> phase when last visited
  private phase: number = 0
  private activeNodes: Map<string, BlockingNode> = new Map() // Nodes waiting for completion
  /** How many dispatches of each node have begun and not yet returned on the call stack. */
  private dispatching: Map<string, number> = new Map()
  /**
   * Depth counter incremented while a synchronous node-dispatch batch is in progress.
   * Prevents premature context disposal when a dead-end branch is encountered before
   * a sibling branch has had a chance to register a blocking node (e.g. delay).
   */
  private batchDepth: number = 0
  /** Per-node state for for-each-light iteration (index for next iteration, length). */
  private forEachLightState: Map<string, { index: number; length: number }> = new Map()
  /** The iteration index of each for-each body this point runs inside, outermost first. */
  private forEachIterationPath: readonly number[] = []
  private completed = false
  private activeTimers: Set<ReturnType<typeof setTimeout>> = new Set()

  // Variable store references (shared with cue)
  public readonly cueLevelVarStore: Map<string, VariableValue>
  public readonly groupLevelVarStore: Map<string, VariableValue>
  /** Shared by every cue group on the sequencer. An effect's chain has an empty one. */
  public readonly crossGroupVarStore: Map<string, VariableValue>

  // Cue data reference for data nodes
  public readonly cueData: CueData | AudioCueData

  /** The warnings of the loaded cue this chain runs for. */
  public readonly unknownValues: UnknownValueWarnings

  /**
   * For a run the next audio frame replaces, how long a look it submits holds after it starts.
   * Unset for every other run, whose looks play as authored.
   */
  public frameHoldMs: number | undefined

  // Callbacks
  private onNodeCompleteCallback?: NodeCompletionCallback
  private onContextCompleteCallback?: ContextCompletionCallback

  constructor(
    eventNode: ContextStartNode,
    cueData: CueData | AudioCueData,
    cueLevelVarStore: Map<string, VariableValue>,
    groupLevelVarStore: Map<string, VariableValue>,
    unknownValues: UnknownValueWarnings,
    crossGroupVarStore: Map<string, VariableValue> = new Map(),
  ) {
    this.id = `${eventNode.id}-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`
    this.eventNode = eventNode
    this.startTime = monotonicNowMs()
    this.cueData = cueData
    this.cueLevelVarStore = cueLevelVarStore
    this.groupLevelVarStore = groupLevelVarStore
    this.crossGroupVarStore = crossGroupVarStore
    this.unknownValues = unknownValues
  }

  /** A variable by name, from the cue store, then the group store, then the cross-group store. */
  public readVariable(name: string): VariableValue | undefined {
    return (
      this.cueLevelVarStore.get(name) ??
      this.groupLevelVarStore.get(name) ??
      this.crossGroupVarStore.get(name)
    )
  }

  /**
   * Set callback for when a node completes.
   */
  public setOnNodeComplete(callback: NodeCompletionCallback): void {
    this.onNodeCompleteCallback = callback
  }

  /**
   * Set callback for when the entire context completes.
   */
  public setOnContextComplete(callback: ContextCompletionCallback): void {
    this.onContextCompleteCallback = callback
  }

  /**
   * Mark a node as visited in the current phase.
   */
  public markVisited(nodeId: string): void {
    this.visitedNodes.set(nodeId, this.phase)
  }

  /**
   * Check if a node has been visited in the current phase (allows re-execution after advancePhase).
   */
  public hasVisited(nodeId: string): boolean {
    return this.visitedNodes.get(nodeId) === this.phase
  }

  /** Record that a node's dispatch has begun, until the matching {@link endDispatch}. */
  public beginDispatch(nodeId: string): void {
    this.dispatching.set(nodeId, (this.dispatching.get(nodeId) ?? 0) + 1)
  }

  public endDispatch(nodeId: string): void {
    const depth = (this.dispatching.get(nodeId) ?? 0) - 1
    if (depth > 0) this.dispatching.set(nodeId, depth)
    else this.dispatching.delete(nodeId)
  }

  /** Whether a node is still being dispatched further up the current call stack. */
  public isDispatching(nodeId: string): boolean {
    return this.dispatching.has(nodeId)
  }

  /**
   * Clear a node from the visited set so it can be re-executed (e.g. for-each-light body nodes each iteration).
   */
  public unmarkVisited(nodeId: string): void {
    this.visitedNodes.delete(nodeId)
  }

  /**
   * Get iteration state for a for-each-light node. Returns undefined if not yet started.
   */
  public getForEachLightState(nodeId: string): { index: number; length: number } | undefined {
    return this.forEachLightState.get(nodeId)
  }

  /**
   * Set iteration state for a for-each-light node (next index and length).
   */
  public setForEachLightState(nodeId: string, state: { index: number; length: number }): void {
    this.forEachLightState.set(nodeId, state)
  }

  /**
   * Clear iteration state for a for-each-light node (when loop is done).
   */
  public clearForEachLightState(nodeId: string): void {
    this.forEachLightState.delete(nodeId)
  }

  /**
   * The iteration index of each enclosing for-each body, outermost first, joined with ':', or
   * undefined outside a for-each body. Effect names and raiser keys carry it, so every pass of
   * nested loops submits under names of its own.
   */
  public getForEachIterationKey(): string | undefined {
    return this.forEachIterationPath.length > 0 ? this.forEachIterationPath.join(':') : undefined
  }

  /** The iteration index of each enclosing for-each body, outermost first. */
  public getForEachIterationPath(): readonly number[] {
    return this.forEachIterationPath
  }

  /** Set the iteration index of each enclosing for-each body, outermost first. */
  public setForEachIterationPath(path: readonly number[]): void {
    this.forEachIterationPath = path
  }

  /**
   * Advance the execution phase. Called when execution resumes from a blocking node (action or delay)
   * so that logic nodes can re-execute in the new phase (enables Action -> Math -> Conditional -> Action loops).
   */
  public advancePhase(): void {
    this.phase++
  }

  /**
   * Signal that a synchronous node-dispatch batch is starting.
   * While batchDepth > 0, tryComplete() will not fire to avoid prematurely
   * disposing the context when a dead-end branch is reached before a sibling
   * branch has had a chance to register a blocking node (e.g. a delay).
   */
  public beginBatch(): void {
    this.batchDepth++
  }

  /**
   * Signal that a synchronous node-dispatch batch has ended.
   * The caller is responsible for calling tryComplete() after endBatch() returns.
   */
  public endBatch(): void {
    if (this.batchDepth > 0) this.batchDepth--
  }

  /**
   * Register an active node (waiting for completion): an action, a delay, or an effect raiser
   * holding the context open until the effect it raised goes idle.
   */
  public registerActiveAction(nodeId: string, actionNode: BlockingNode): void {
    this.activeNodes.set(nodeId, actionNode)
  }

  /**
   * Check whether a specific node is still registered as an active (blocking) action.
   * Used by delay timer callbacks to guard against phase-mismatch: other blocking nodes
   * can advance the execution phase while a delay waits, making hasVisited() unreliable.
   */
  public isActionActive(nodeId: string): boolean {
    return this.activeNodes.has(nodeId)
  }

  /**
   * Mark an action node as complete and remove from active set (no callback).
   * Used for intermediate chain members so only the last action triggers continuation.
   */
  public completeActionSilent(nodeId: string): void {
    this.activeNodes.delete(nodeId)
  }

  /**
   * Mark an action node as complete and remove from active set.
   */
  public completeAction(nodeId: string): void {
    if (!this.activeNodes.has(nodeId)) return
    this.activeNodes.delete(nodeId)
    if (this.onNodeCompleteCallback) {
      this.onNodeCompleteCallback(nodeId)
    }
  }

  /**
   * Run `onFire` once `delayMs` has passed, on a timer this context clears on dispose. The delay is
   * clamped to what setTimeout honours.
   */
  public startTimer(onFire: () => void, delayMs: number): void {
    const timerId = setTimeout(() => {
      this.activeTimers.delete(timerId)
      onFire()
    }, clampTimerDelayMs(delayMs))
    this.activeTimers.add(timerId)
  }

  /**
   * Check if any actions are still active.
   */
  public hasActiveActions(): boolean {
    return this.activeNodes.size > 0
  }

  /**
   * Check if execution is complete (no active nodes). Pure getter, no side effects.
   */
  public isComplete(): boolean {
    return !this.hasActiveActions()
  }

  /**
   * If execution is complete, fire the context-complete callback once and return true.
   * Safe to call multiple times; callback fires at most once.
   * Returns false while there are active actions, a for-each-light loop is in progress,
   * or a synchronous node-dispatch batch is still running (batchDepth > 0).
   */
  public tryComplete(): boolean {
    if (this.hasActiveActions()) return false
    if (this.forEachLightState.size > 0) return false
    if (this.batchDepth > 0) return false
    if (this.completed) return true
    this.completed = true
    if (this.onContextCompleteCallback) {
      this.onContextCompleteCallback()
    }
    return true
  }

  /**
   * Get debug info about this context.
   */
  public getDebugInfo() {
    return {
      id: this.id,
      eventNodeId: this.eventNode.id,
      startTime: this.startTime,
      phase: this.phase,
      visitedNodes: Array.from(this.visitedNodes.keys()),
      activeNodes: Array.from(this.activeNodes.keys()),
    }
  }

  /**
   * Clean up context resources. Clears all active delay timers.
   */
  public dispose(): void {
    for (const timerId of this.activeTimers) {
      clearTimeout(timerId)
    }
    this.activeTimers.clear()
    this.visitedNodes.clear()
    this.phase = 0
    this.batchDepth = 0
    this.activeNodes.clear()
    this.forEachLightState.clear()
    this.forEachIterationPath = []
    this.onNodeCompleteCallback = undefined
    this.onContextCompleteCallback = undefined
  }
}
