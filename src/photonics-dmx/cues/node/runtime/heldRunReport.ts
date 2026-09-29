import { cueKeyOf, type CompiledNetCue } from '../compiler/NodeCueCompiler'
import { CueType } from '../../types/cueTypes'
import type { ValueSource } from '../../types/nodeCueTypes'
import type { ExecutionState } from './executionTypes'

const LIFECYCLE_EVENT_TYPES: ReadonlySet<string> = new Set(['cue-started', 'cue-called'])

/** A value source as an author would recognise it in the editor. */
function sourceLabel(source: ValueSource): string {
  return source.source === 'variable' ? `variable ${source.name}` : String(source.value)
}

/** One blocking node, with what it waits on where the graph states it. */
function describeNode(compiled: CompiledNetCue, nodeId: string): string {
  const action = compiled.actionMap.get(nodeId)
  if (action) {
    const { waitForCondition, waitUntilCondition } = action.timing
    return `${nodeId} (${action.effectType}, wait for ${sourceLabel(waitForCondition)}, wait until ${sourceLabel(waitUntilCondition)})`
  }
  const logic = compiled.logicMap.get(nodeId)
  if (logic) return `${nodeId} (${logic.logicType})`
  const raiser = compiled.effectRaiserMap.get(nodeId)
  if (raiser) return `${nodeId} (raises effect ${raiser.effectId})`
  return nodeId
}

/**
 * Whether an expired run is worth a warning. The Fallback re-fires on a timer while YARG sends no
 * cue, so one that loops in its own run is routinely restarted by those re-fires.
 */
export function reportsExpiredRun(compiled: CompiledNetCue): boolean {
  return cueKeyOf(compiled.definition) !== CueType.Fallback
}

/**
 * Names the nodes a cue's lifecycle run is held on, for the warning logged when the run expires,
 * so a look that held for the whole expiry can be traced to the node that never let go.
 */
export function describeHeldLifecycleRun(
  compiled: CompiledNetCue,
  cueId: string,
  heldMs: number,
  state: ExecutionState,
): string {
  const nodes = state.activeContexts
    .filter((context) => LIFECYCLE_EVENT_TYPES.has(context.eventType))
    .flatMap((context) => context.activeNodes.map((nodeId) => describeNode(compiled, nodeId)))
  const waitingOn = nodes.length > 0 ? nodes.join(', ') : 'no blocking node'
  const seconds = (heldMs / 1000).toFixed(1)
  return `Cue "${cueId}" held its lifecycle run for ${seconds} s waiting on ${waitingOn}. Restarting it with the newest frame.`
}
