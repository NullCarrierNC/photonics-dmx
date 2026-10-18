/**
 * Locates loops among a node graph's connections, and tells which nodes can hold a graph until a
 * later frame, for file validation, the compilers and the cue editor.
 */
import type { ActionNode, Connection, LogicNode, ValueSource } from '../../types/nodeCueTypes'

type Edge = Pick<Connection, 'from' | 'to'>

/**
 * Whether a timing value is the literal 'none', the only value that is certain not to wait. An
 * absent value means 'none'.
 */
const isLiteralNone = (value: ValueSource | null | undefined): boolean =>
  value == null || (value.source === 'literal' && value.value === 'none')

/** Whether an action can hold its graph: either of its waits is anything but the literal 'none'. */
export const actionMayWait = (action: Pick<ActionNode, 'timing'>): boolean =>
  !isLiteralNone(action.timing?.waitForCondition) ||
  !isLiteralNone(action.timing?.waitUntilCondition)

/** Whether a logic node can hold its graph, which only a delay does. */
export const logicMayWait = (logic: Pick<LogicNode, 'logicType'>): boolean =>
  logic.logicType === 'delay'

/** Adjacency over the edges whose two ends are both in `nodeIds`. */
function adjacencyWithin(
  edges: readonly Edge[],
  nodeIds: ReadonlySet<string>,
): Map<string, string[]> {
  const adjacency = new Map<string, string[]>()
  for (const edge of edges) {
    if (!nodeIds.has(edge.from) || !nodeIds.has(edge.to)) continue
    const targets = adjacency.get(edge.from) ?? []
    targets.push(edge.to)
    adjacency.set(edge.from, targets)
  }
  return adjacency
}

/** Strongly connected components (Tarjan), visiting nodes in `nodeIds` order. */
function stronglyConnected(
  nodeIds: ReadonlySet<string>,
  adjacency: Map<string, string[]>,
): string[][] {
  const index = new Map<string, number>()
  const lowLink = new Map<string, number>()
  const stack: string[] = []
  const onStack = new Set<string>()
  const components: string[][] = []

  const visit = (id: string): void => {
    index.set(id, index.size)
    lowLink.set(id, index.get(id)!)
    stack.push(id)
    onStack.add(id)
    for (const next of adjacency.get(id) ?? []) {
      if (!index.has(next)) {
        visit(next)
        lowLink.set(id, Math.min(lowLink.get(id)!, lowLink.get(next)!))
      } else if (onStack.has(next)) {
        lowLink.set(id, Math.min(lowLink.get(id)!, index.get(next)!))
      }
    }
    if (lowLink.get(id) !== index.get(id)) return
    const component: string[] = []
    let member: string
    do {
      member = stack.pop()!
      onStack.delete(member)
      component.push(member)
    } while (member !== id)
    components.push(component)
  }

  for (const id of nodeIds) {
    if (!index.has(id)) visit(id)
  }
  return components
}

/** The shortest path from `start` back to itself inside one component. */
function loopThrough(
  start: string,
  members: ReadonlySet<string>,
  adjacency: Map<string, string[]>,
): string[] {
  const parent = new Map<string, string>()
  const queue = [start]
  while (queue.length > 0) {
    const id = queue.shift()!
    for (const next of adjacency.get(id) ?? []) {
      if (next === start) {
        const path = [start]
        for (let at = id; at !== start; at = parent.get(at)!) path.splice(1, 0, at)
        return [...path, start]
      }
      if (!members.has(next) || parent.has(next)) continue
      parent.set(next, id)
      queue.push(next)
    }
  }
  return [start, start]
}

/**
 * One loop per strongly connected component among `nodeIds`, as a path that starts and ends on the
 * same node, the first member in `nodeIds` order. With `through`, only components holding one of
 * those nodes are reported, each path starting from the first of them.
 */
export function findLoops(
  edges: readonly Edge[],
  nodeIds: ReadonlySet<string>,
  through?: ReadonlySet<string>,
): string[][] {
  const adjacency = adjacencyWithin(edges, nodeIds)
  const order = [...nodeIds]
  const loops: string[][] = []
  for (const component of stronglyConnected(nodeIds, adjacency)) {
    const members = new Set(component)
    const start = order.find((id) => members.has(id) && (!through || through.has(id)))
    if (start === undefined) continue
    const isLoop = component.length > 1 || (adjacency.get(start) ?? []).includes(start)
    if (isLoop) loops.push(loopThrough(start, members, adjacency))
  }
  return loops.sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]))
}

/**
 * Reports each loop made of logic nodes alone in which none can wait. A loop through a delay runs
 * one pass per delay, as a loop through a waiting action does.
 */
export const detectCycles = (
  connections: readonly Edge[],
  logicNodes: readonly Pick<LogicNode, 'id' | 'logicType'>[],
): string[] => {
  const logicIds = new Set(logicNodes.filter((node) => !logicMayWait(node)).map((node) => node.id))
  return findLoops(connections, logicIds).map(
    (loop) => `Circular dependency detected: ${loop.join(' → ')}`,
  )
}

/** Whether `to` can be reached from `from` along edges between nodes in `nodeIds`. */
export function reaches(
  edges: readonly Edge[],
  nodeIds: ReadonlySet<string>,
  from: string,
  to: string,
): boolean {
  const adjacency = adjacencyWithin(edges, nodeIds)
  const seen = new Set([from])
  const pending = [from]
  while (pending.length > 0) {
    const id = pending.pop()!
    if (id === to) return true
    for (const next of adjacency.get(id) ?? []) {
      if (seen.has(next)) continue
      seen.add(next)
      pending.push(next)
    }
  }
  return false
}
