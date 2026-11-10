import type {
  Connection,
  EventListenerNode,
  EventRaiserNode,
  NodeCueFile,
} from '../../types/nodeCueTypes'

type ForkGraphNodes = {
  eventRaisers?: readonly EventRaiserNode[]
  eventListeners?: readonly EventListenerNode[]
}

/** Every node reachable from `start` along `connections`, `start` left out. */
function reachableFrom(start: string, connections: readonly Connection[]): Set<string> {
  const seen = new Set<string>()
  const pending = [start]
  while (pending.length > 0) {
    const id = pending.pop()!
    for (const edge of connections) {
      if (edge.from !== id || seen.has(edge.to)) continue
      seen.add(edge.to)
      pending.push(edge.to)
    }
  }
  seen.delete(start)
  return seen
}

/** A run that can fire more than one of the raisers counted. */
const MANY = 'many'

/**
 * The raisers counted that one run can fire: one entry per way the run can go, holding the raiser
 * that way fires or `undefined` for none, or {@link MANY}.
 */
type Fired = ReadonlySet<string | undefined> | typeof MANY

const NONE: Fired = new Set([undefined])

/** What a run fires when it takes every one of `parts`. */
function together(parts: readonly Fired[]): Fired {
  let ways: Fired = NONE
  for (const part of parts) {
    if (ways === MANY || part === MANY) return MANY
    const next = new Set<string | undefined>()
    for (const a of ways) {
      for (const b of part) {
        if (a !== undefined && b !== undefined && a !== b) return MANY
        next.add(a ?? b)
      }
    }
    ways = next
  }
  return ways
}

/** What a run fires when it takes one of `parts`. */
function either(parts: readonly Fired[]): Fired {
  const ways = new Set<string | undefined>()
  for (const part of parts) {
    if (part === MANY) return MANY
    for (const way of part) ways.add(way)
  }
  return ways
}

/** Whether some way a run can go fires a raiser counted. */
const firesAny = (fired: Fired): boolean =>
  fired === MANY || [...fired].some((way) => way !== undefined)

/** Ports whose edges a run does not simply follow once. */
const BRANCH_PORTS = new Set(['true', 'false', 'each'])

/**
 * What one run from `start` fires of the raisers `counted` picks. A run passes each node once and
 * takes one of a node's `true` and `false` ports, and the body on an `each` port runs once per
 * light.
 */
function firedFrom(
  start: string,
  edgesFrom: ReadonlyMap<string, readonly Connection[]>,
  counted: (id: string) => boolean,
): Fired {
  const known = new Map<string, Fired>()
  const open = new Set<string>()
  const visit = (id: string): Fired => {
    const done = known.get(id)
    if (done) return done
    if (open.has(id)) return NONE
    open.add(id)
    const edges = edgesFrom.get(id) ?? []
    const via = (port: string): Fired =>
      together(edges.filter((edge) => edge.fromPort === port).map((edge) => visit(edge.to)))
    const fired = together([
      counted(id) ? new Set([id]) : NONE,
      ...edges
        .filter((edge) => !BRANCH_PORTS.has(edge.fromPort ?? ''))
        .map((edge) => visit(edge.to)),
      either([via('true'), via('false')]),
      firesAny(via('each')) ? MANY : NONE,
    ])
    open.delete(id)
    known.set(id, fired)
    return fired
  }
  return visit(start)
}

/**
 * The events of a graph whose runs multiply: each raise of one leads, through its listeners and
 * any events they raise, to more than one raise of it again. One raise starts one run per
 * listener, so an event goes on raising itself once per raise only when every event on the way
 * back has a single way on.
 */
function forkingEvents(nodes: ForkGraphNodes, connections: readonly Connection[]): string[] {
  const listeners = (nodes.eventListeners ?? []).filter((listener) => listener.eventName)
  const raiserEvent = new Map(
    (nodes.eventRaisers ?? [])
      .filter((raiser) => raiser.eventName)
      .map((raiser) => [raiser.id, raiser.eventName]),
  )
  const heard = new Set(listeners.map((listener) => listener.eventName))
  const edgesFrom = new Map<string, Connection[]>()
  for (const edge of connections) {
    edgesFrom.set(edge.from, [...(edgesFrom.get(edge.from) ?? []), edge])
  }

  // The heard events one raise of an event leads to raising.
  const raises = new Map<string, Set<string>>()
  for (const listener of listeners) {
    const next = raises.get(listener.eventName) ?? new Set<string>()
    for (const id of reachableFrom(listener.id, connections)) {
      const raised = raiserEvent.get(id)
      if (raised && heard.has(raised)) next.add(raised)
    }
    raises.set(listener.eventName, next)
  }

  const leadsTo = (from: string, to: string): boolean => {
    const seen = new Set<string>()
    const pending = [from]
    while (pending.length > 0) {
      for (const next of raises.get(pending.pop()!)?.keys() ?? []) {
        if (next === to) return true
        if (seen.has(next)) continue
        seen.add(next)
        pending.push(next)
      }
    }
    return false
  }

  return [...raises.keys()].filter((event) => {
    const back = new Set([...heard].filter((next) => leadsTo(next, event)))
    const counted = (id: string): boolean => back.has(raiserEvent.get(id) ?? '')
    let backToEvent = 0
    for (const listener of listeners) {
      if (listener.eventName !== event) continue
      const fired = firedFrom(listener.id, edgesFrom, counted)
      if (fired === MANY) return true
      if (firesAny(fired)) backToEvent++
    }
    return backToEvent > 1
  })
}

/** The warning for each event of a graph whose runs multiply, `label` naming the graph. */
export function eventForkWarnings(
  label: string,
  nodes: ForkGraphNodes,
  connections: readonly Connection[],
): string[] {
  return forkingEvents(nodes, connections).map(
    (event) =>
      `${label}: event '${event}' is raised again more than once for each time it is raised, so the runs its listeners start multiply on every pass.`,
  )
}

/** Warn about a cue whose events raise themselves again more than once per raise. */
export function checkEventForks(file: NodeCueFile, _errors: string[], warnings: string[]): void {
  for (const cue of file.cues) {
    warnings.push(...eventForkWarnings(`cue '${cue.name}'`, cue.nodes, cue.connections))
  }
}
