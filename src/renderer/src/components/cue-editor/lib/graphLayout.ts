/**
 * Graph layout for node cues and effects: where each node sits on the canvas.
 *
 * Shared by the editor's prettify action and the batch tool that lays out the shipped cue
 * libraries. Applies positions in memory only.
 *
 * Every entry node (one nothing connects into, normally an event) heads a tree that reads top to
 * bottom. A node's followers stand below it: a single follower straight under it, parallel
 * followers side by side with the node centred over them, and a two-port node's true (or each)
 * side to its left and false (or done) side to its right, the node centred between them. A node
 * that several branches rejoin at sits under the node those branches forked from, below all of
 * them. Rows step by the height each node draws, so a column stays tight, and sibling blocks are
 * only pushed apart where they would otherwise touch.
 *
 * The cue-started and cue-called trees stand at the left in full height. Every other tree is
 * packed to their right in rows of at most SHELF_WIDTH, in event order with each "on" event before
 * its "off". Notes have no connections, so each keeps its offset from the nearest node it sat by.
 */

import { LOGIC_NODE_META, LogicNode } from '../../../../../photonics-dmx/cues/types/nodeCueTypes'

// ─── Types (minimal shape matching cue/effect nodes + connections) ─────────────

export type NodePositions = Record<string, { x: number; y: number }>

export type LayoutResult = {
  nodePositions: NodePositions
  viewport: { x: number; y: number; zoom: number }
}

interface NodeMeta {
  type: string
  eventType?: string
  logicType?: string
  /** Effect raisers draw one line per parameter. */
  paramCount?: number
}

interface GraphNodesInput {
  events?: Array<{ id: string; type: string; eventType?: string }>
  actions?: Array<{ id: string; type: string }>
  logic?: Array<{ id: string; type: string; logicType?: string }>
  eventRaisers?: Array<{ id: string; type: string }>
  eventListeners?: Array<{ id: string; type: string }>
  effectRaisers?: Array<{ id: string; type: string; parameterValues?: Record<string, unknown> }>
  effectListeners?: Array<{ id: string; type: string; eventType?: string }>
  notes?: Array<{ id: string; type?: string }>
}

interface ConnectionInput {
  from: string
  to: string
  fromPort?: string
  toPort?: string
}

// ─── Constants ───────────────────────────────────────────────────────────────

/** Gap between a node and the row of its followers. */
const ROW_GAP = 12
/** Clearance kept between sibling blocks where they meet. */
const SIBLING_GAP = 80
/** How far a two-port node's lone branch sits to its side, centre to centre. */
const BRANCH_OFFSET = 140
/** Gap between the trees of an on/off pair, and between the lifecycle trees. */
const TREE_GAP = 100
/** Gap between unrelated trees in a shelf row. */
const UNIT_GAP = 220
/** Gap between shelf rows. */
const SHELF_ROW_GAP = 50
/** Gap between the lifecycle trees and the shelf. */
const SHELF_INDENT = 200
/** A shelf row wraps once it is this wide. */
const SHELF_WIDTH = 1300
const JITTER_X = 12
/** Two rows jittered toward each other still keep half the row gap between them. */
const JITTER_Y = ROW_GAP / 4
/** Where a note with no position of its own goes, above its tree's entry node. */
const NOTES_Y_OFFSET = -160
const NOTES_STACK = 140

const LIFECYCLE_EVENTS = new Set(['cue-started', 'cue-called'])

const EVENT_TYPE_ORDER: Record<string, number> = {
  'cue-started': 0,
  'cue-called': 1,
  'beat': 2,
  'measure': 3,
  'keyframe': 4,
  'other': 99,
}

const LEFT_PORTS = new Set(['true', 'each'])
const RIGHT_PORTS = new Set(['false', 'done'])

// ─── Seeded PRNG (mulberry32) ─────────────────────────────────────────────────

function makeRng(seed: number): () => number {
  let s = seed >>> 0
  return function () {
    s += 0x6d2b79f5
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function jitter(rng: () => number, maxX: number, maxY: number): { dx: number; dy: number } {
  return {
    dx: (rng() * 2 - 1) * maxX,
    dy: (rng() * 2 - 1) * maxY,
  }
}

function hashStr(s: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

// ─── Node size estimates (layout only; matches React node rough dimensions) ───

export function estimateNodeSize(meta: NodeMeta): { w: number; h: number } {
  const { type, eventType, logicType } = meta
  if (type === 'notes') return { w: 320, h: 120 }
  if (type === 'action') return { w: 180, h: 128 }
  if (type === 'event' || type === 'effect-listener') {
    if (eventType === 'audio-trigger') return { w: 180, h: 132 }
    return { w: 160, h: 72 }
  }
  if (type === 'effect-raiser') {
    const params = meta.paramCount ?? 0
    return { w: 200, h: 76 + (params > 0 ? 18 + 16 * params : 20) }
  }
  if (type === 'logic') {
    const lt = logicType ?? ''
    // Two-port nodes (conditional/frame-gate true-false, for-each-light/led-changed each-done) need the
    // wider box so both bottom handle labels fit.
    const ports = LOGIC_NODE_META[lt as LogicNode['logicType']]?.ports
    if (ports === 'true-false' || ports === 'each-done') return { w: 200, h: 110 }
    if (lt === 'cue-data' || lt === 'config-data' || lt === 'build-ring') return { w: 200, h: 96 }
    if (lt === 'stop-effect') return { w: 180, h: 72 }
    return { w: 180, h: 88 }
  }
  return { w: 160, h: 80 }
}

// ─── Graph building ───────────────────────────────────────────────────────────

function collectNodes(nodes: GraphNodesInput): Map<string, NodeMeta> {
  const map = new Map<string, NodeMeta>()

  for (const n of nodes.events ?? []) map.set(n.id, { type: n.type, eventType: n.eventType })
  for (const n of nodes.actions ?? []) map.set(n.id, { type: n.type })
  for (const n of nodes.logic ?? []) map.set(n.id, { type: n.type, logicType: n.logicType })
  for (const n of nodes.eventRaisers ?? []) map.set(n.id, { type: n.type })
  for (const n of nodes.eventListeners ?? []) map.set(n.id, { type: n.type })
  for (const n of nodes.effectRaisers ?? [])
    map.set(n.id, { type: n.type, paramCount: Object.keys(n.parameterValues ?? {}).length })
  for (const n of nodes.effectListeners ?? [])
    map.set(n.id, { type: n.type, eventType: n.eventType })
  for (const n of nodes.notes ?? []) map.set(n.id, { type: n.type ?? 'notes' })

  return map
}

interface EdgeEnd {
  to: string
  fromPort?: string
}
interface EdgeFrom {
  from: string
  fromPort?: string
}

function buildGraph(
  connections: ConnectionInput[] | undefined,
  nodeMap: Map<string, NodeMeta>,
): { outEdges: Map<string, EdgeEnd[]>; inEdges: Map<string, EdgeFrom[]> } {
  const outEdges = new Map<string, EdgeEnd[]>()
  const inEdges = new Map<string, EdgeFrom[]>()

  for (const id of nodeMap.keys()) {
    outEdges.set(id, [])
    inEdges.set(id, [])
  }

  for (const conn of connections ?? []) {
    const { from, to, fromPort } = conn
    if (!nodeMap.has(from) || !nodeMap.has(to)) continue
    if (from === to) continue
    outEdges.get(from)!.push({ to, fromPort })
    inEdges.get(to)!.push({ from, fromPort })
  }

  return { outEdges, inEdges }
}

/** Nodes in an order where every node follows the nodes that connect into it, cycles aside. */
function topologicalOrder(
  nodeMap: Map<string, NodeMeta>,
  outEdges: Map<string, EdgeEnd[]>,
  inEdges: Map<string, EdgeFrom[]>,
): string[] {
  const inDegree = new Map<string, number>()
  for (const id of nodeMap.keys()) inDegree.set(id, inEdges.get(id)?.length ?? 0)
  const queue: string[] = []
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id)
  }
  const order: string[] = []
  const visited = new Set<string>()
  while (queue.length > 0) {
    const id = queue.shift()!
    if (visited.has(id)) continue
    visited.add(id)
    order.push(id)
    for (const { to } of outEdges.get(id) ?? []) {
      inDegree.set(to, (inDegree.get(to) ?? 0) - 1)
      if (inDegree.get(to) === 0) queue.push(to)
    }
  }
  // Nodes on a cycle never reach degree zero: they follow everything else, in id order.
  const rest = [...nodeMap.keys()].filter((id) => !visited.has(id)).sort()
  return order.concat(rest)
}

// ─── Tree building ────────────────────────────────────────────────────────────

/**
 * Where each node hangs in its tree. A node with one incoming connection is a child of that node
 * on that port. A node several branches rejoin at hangs below the nearest node every one of those
 * branches passes through, or when they come from different trees, under the first of them.
 */
interface TreeShape {
  roots: string[]
  /** Followers by port: left (true/each), mid (no port) and right (false/done). */
  children: Map<string, { left: string[]; mid: string[]; right: string[] }>
  /** Merge nodes that sit below a node, after all its followers. */
  below: Map<string, string[]>
}

function buildTree(
  nodeMap: Map<string, NodeMeta>,
  outEdges: Map<string, EdgeEnd[]>,
  inEdges: Map<string, EdgeFrom[]>,
): TreeShape {
  const order = topologicalOrder(nodeMap, outEdges, inEdges)
  const rank = new Map(order.map((id, i) => [id, i]))
  const parent = new Map<string, string>()
  const children = new Map<string, { left: string[]; mid: string[]; right: string[] }>()
  const below = new Map<string, string[]>()
  const roots: string[] = []
  for (const id of nodeMap.keys()) children.set(id, { left: [], mid: [], right: [] })

  const ancestors = (id: string): string[] => {
    const chain = [id]
    let cur = id
    while (parent.has(cur)) {
      cur = parent.get(cur)!
      chain.push(cur)
    }
    return chain
  }

  for (const id of order) {
    // Only connections from nodes placed before this one count, so a loop back never makes a node
    // its own ancestor.
    const preds = (inEdges.get(id) ?? []).filter((e) => (rank.get(e.from) ?? 0) < rank.get(id)!)
    if (preds.length === 0) {
      roots.push(id)
      continue
    }
    if (preds.length === 1) {
      const { from, fromPort } = preds[0]
      parent.set(id, from)
      const slot = children.get(from)!
      if (fromPort && LEFT_PORTS.has(fromPort)) slot.left.push(id)
      else if (fromPort && RIGHT_PORTS.has(fromPort)) slot.right.push(id)
      else slot.mid.push(id)
      continue
    }
    const chains = preds.map((e) => ancestors(e.from))
    const shared = chains[0].find((a) => chains.every((chain) => chain.includes(a)))
    const anchor = shared ?? preds[0].from
    parent.set(id, anchor)
    if (shared) {
      if (!below.has(anchor)) below.set(anchor, [])
      below.get(anchor)!.push(id)
    } else {
      children.get(anchor)!.mid.push(id)
    }
  }

  return { roots, children, below }
}

// ─── Block layout ─────────────────────────────────────────────────────────────

/** A node's box within a block, x and y of its top-left corner. */
interface Rect {
  id: string
  x: number
  y: number
  w: number
  h: number
}

/** A laid-out subtree: rects relative to the subtree's own centre line (x = 0) and top (y = 0). */
interface Block {
  rects: Rect[]
  bottom: number
}

/** Whether two rects share a band of rows, counting the space the jitter can close as shared. */
function rectsTouch(a: Rect, b: Rect): boolean {
  const near = 2 * JITTER_Y
  return a.y < b.y + b.h + near && b.y < a.y + a.h + near
}

/** The least offset that keeps `block` clear to the right of the rects already placed. */
function clearanceOffset(placed: Rect[], block: Block, gap: number): number {
  let offset = -Infinity
  for (const a of placed) {
    for (const b of block.rects) {
      if (!rectsTouch(a, b)) continue
      offset = Math.max(offset, a.x + a.w + gap - b.x)
    }
  }
  return offset
}

function shifted(block: Block, dx: number, dy: number): Rect[] {
  return block.rects.map((r) => ({ ...r, x: r.x + dx, y: r.y + dy }))
}

function layoutBlock(id: string, nodeMap: Map<string, NodeMeta>, tree: TreeShape): Block {
  const { w, h } = estimateNodeSize(nodeMap.get(id)!)
  const rects: Rect[] = [{ id, x: -w / 2, y: 0, w, h }]
  let bottom = h

  const slot = tree.children.get(id) ?? { left: [], mid: [], right: [] }
  const ordered = [
    ...slot.left.map((c) => ({ side: 'left' as const, block: layoutBlock(c, nodeMap, tree) })),
    ...slot.mid.map((c) => ({ side: 'mid' as const, block: layoutBlock(c, nodeMap, tree) })),
    ...slot.right.map((c) => ({ side: 'right' as const, block: layoutBlock(c, nodeMap, tree) })),
  ]

  if (ordered.length > 0) {
    const rowTop = h + ROW_GAP
    // Side by side, each block only as far right as the ones before it need.
    const offsets: number[] = []
    const placed: Rect[] = []
    for (const { block } of ordered) {
      const atTop = { ...block, rects: shifted(block, 0, rowTop) }
      const needed = clearanceOffset(placed, atTop, SIBLING_GAP)
      const offset = Math.max(Number.isFinite(needed) ? needed : 0, offsets.at(-1) ?? 0)
      offsets.push(offset)
      placed.push(...shifted(atTop, offset, 0))
    }

    // Centre this node over its followers: between the nearest true and false branches when it
    // has both, a branch offset beside a lone one, or over the middle of plain followers.
    const lastLeft = slot.left.length - 1
    const firstRight = slot.left.length + slot.mid.length
    let centre: number
    if (slot.left.length > 0 && slot.right.length > 0) {
      const spread = 2 * BRANCH_OFFSET - (offsets[firstRight] - offsets[lastLeft])
      if (spread > 0) for (let i = firstRight; i < offsets.length; i++) offsets[i] += spread
      centre = (offsets[lastLeft] + offsets[firstRight]) / 2
    } else if (slot.left.length > 0 && slot.mid.length === 0) {
      centre = offsets[lastLeft] + BRANCH_OFFSET
    } else if (slot.right.length > 0 && slot.mid.length === 0) {
      centre = offsets[firstRight] - BRANCH_OFFSET
    } else {
      centre = (offsets[0] + offsets[offsets.length - 1]) / 2
    }

    ordered.forEach(({ block }, i) => {
      rects.push(...shifted(block, offsets[i] - centre, rowTop))
      bottom = Math.max(bottom, rowTop + block.bottom)
    })
  }

  // The nodes this node's branches rejoin at sit centred under everything above, side by side.
  const merges = (tree.below.get(id) ?? []).map((m) => layoutBlock(m, nodeMap, tree))
  if (merges.length > 0) {
    const rowTop = bottom + ROW_GAP
    const offsets: number[] = []
    const placed: Rect[] = []
    for (const block of merges) {
      const atTop = { ...block, rects: shifted(block, 0, rowTop) }
      const needed = clearanceOffset(placed, atTop, SIBLING_GAP)
      const offset = Math.max(Number.isFinite(needed) ? needed : 0, offsets.at(-1) ?? 0)
      offsets.push(offset)
      placed.push(...shifted(atTop, offset, 0))
    }
    const centre = (offsets[0] + offsets[offsets.length - 1]) / 2
    merges.forEach((block, i) => {
      rects.push(...shifted(block, offsets[i] - centre, rowTop))
      bottom = Math.max(bottom, rowTop + block.bottom)
    })
  }

  return { rects, bottom }
}

// ─── Tree placement ───────────────────────────────────────────────────────────

function bounds(rects: Rect[]): { minX: number; maxX: number; minY: number; maxY: number } {
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (const r of rects) {
    minX = Math.min(minX, r.x)
    maxX = Math.max(maxX, r.x + r.w)
    minY = Math.min(minY, r.y)
    maxY = Math.max(maxY, r.y + r.h)
  }
  return { minX, maxX, minY, maxY }
}

function eventOrder(meta: NodeMeta | undefined): number {
  if (!meta || (meta.type !== 'event' && meta.type !== 'effect-listener')) {
    return EVENT_TYPE_ORDER.other
  }
  return EVENT_TYPE_ORDER[meta.eventType ?? ''] ?? EVENT_TYPE_ORDER.other
}

/** Sorts an "off" event straight after the "on" it pairs with, else by name. */
function eventSortName(meta: NodeMeta | undefined): string {
  const name = meta?.eventType ?? ''
  return name.endsWith('-off') ? `${name.slice(0, -4)}-on~` : name
}

function isLifecycle(meta: NodeMeta | undefined): boolean {
  return meta?.type === 'event' && LIFECYCLE_EVENTS.has(meta.eventType ?? '')
}

/**
 * Places every tree: lifecycle trees side by side at the left, the rest in shelf rows to their
 * right. Returns each node's top-left position.
 */
function placeTrees(
  roots: string[],
  nodeMap: Map<string, NodeMeta>,
  tree: TreeShape,
): NodePositions {
  const sortedRoots = [...roots].sort((a, b) => {
    const ma = nodeMap.get(a)
    const mb = nodeMap.get(b)
    return (
      eventOrder(ma) - eventOrder(mb) ||
      eventSortName(ma).localeCompare(eventSortName(mb)) ||
      a.localeCompare(b)
    )
  })
  const positions: NodePositions = {}
  const place = (rects: Rect[], dx: number, dy: number): void => {
    for (const r of rects) positions[r.id] = { x: r.x + dx, y: r.y + dy }
  }

  const lifecycle = sortedRoots.filter((id) => isLifecycle(nodeMap.get(id)))
  const others = sortedRoots.filter((id) => !isLifecycle(nodeMap.get(id)))

  const placedRects: Rect[] = []
  let shelfX = 0
  for (const root of lifecycle) {
    const block = layoutBlock(root, nodeMap, tree)
    const needed = clearanceOffset(placedRects, block, TREE_GAP)
    const dx = Number.isFinite(needed) ? needed : 0
    const dxAligned = placedRects.length === 0 ? -bounds(block.rects).minX : dx
    place(block.rects, dxAligned, 0)
    placedRects.push(...shifted(block, dxAligned, 0))
    shelfX = Math.max(shelfX, bounds(placedRects).maxX + SHELF_INDENT)
  }
  if (lifecycle.length === 0) shelfX = 0

  // An "on" event and its "off" stay side by side on one row, so a pair never splits at a wrap.
  const units: string[][] = []
  for (let i = 0; i < others.length; i++) {
    const next = others[i + 1]
    if (next && offPartnerOf(nodeMap.get(others[i])) === nodeMap.get(next)?.eventType) {
      units.push([others[i], next])
      i++
    } else {
      units.push([others[i]])
    }
  }

  let x = shelfX
  let rowTop = 0
  let rowBottom = 0
  for (const unit of units) {
    const blocks = unit.map((root) => layoutBlock(root, nodeMap, tree))
    const widths = blocks.map((block) => {
      const b = bounds(block.rects)
      return b.maxX - b.minX
    })
    const unitWidth = widths.reduce((sum, w) => sum + w, 0) + TREE_GAP * (unit.length - 1)
    if (x > shelfX && x + unitWidth > shelfX + SHELF_WIDTH) {
      x = shelfX
      rowTop = rowBottom + SHELF_ROW_GAP
    }
    blocks.forEach((block, i) => {
      place(block.rects, x - bounds(block.rects).minX, rowTop)
      rowBottom = Math.max(rowBottom, rowTop + block.bottom)
      x += widths[i] + (i < blocks.length - 1 ? TREE_GAP : UNIT_GAP)
    })
  }

  return positions
}

/** The event that switches off what `meta` switches on: `x-on` or `x` pairs with `x-off`. */
function offPartnerOf(meta: NodeMeta | undefined): string | undefined {
  const name = meta?.eventType
  if (!name || name.endsWith('-off')) return undefined
  return name.endsWith('-on') ? `${name.slice(0, -3)}-off` : `${name}-off`
}

// ─── Notes ────────────────────────────────────────────────────────────────────

/**
 * Keeps each note by the node it sat nearest, moving with it. A note with no position of its own
 * goes above the first tree's entry node, stacked above any note already there.
 */
function placeNotes(
  noteIds: string[],
  positions: NodePositions,
  existing: NodePositions,
  firstRoot: string | undefined,
): void {
  const graphIds = Object.keys(positions)
  let stacked = 0
  for (const noteId of noteIds) {
    const old = existing[noteId]
    if (old && typeof old.x === 'number' && typeof old.y === 'number' && graphIds.length > 0) {
      let nearest: string | undefined
      let best = Infinity
      for (const id of graphIds) {
        const was = existing[id]
        if (!was) continue
        const d = Math.hypot(was.x - old.x, was.y - old.y)
        if (d < best) {
          best = d
          nearest = id
        }
      }
      if (nearest) {
        const was = existing[nearest]
        const now = positions[nearest]
        positions[noteId] = { x: now.x + (old.x - was.x), y: now.y + (old.y - was.y) }
        continue
      }
    }
    const anchor = firstRoot ? positions[firstRoot] : undefined
    positions[noteId] = {
      x: anchor?.x ?? 0,
      y: (anchor?.y ?? 0) + NOTES_Y_OFFSET - stacked * NOTES_STACK,
    }
    stacked++
  }
}

// ─── Viewport ─────────────────────────────────────────────────────────────────

function computeViewport(positions: NodePositions): { x: number; y: number; zoom: number } {
  const xs = Object.values(positions).map((p) => p.x)
  const ys = Object.values(positions).map((p) => p.y)

  if (xs.length === 0) return { x: 0, y: 0, zoom: 0.75 }

  const minX = Math.min(...xs)
  const maxX = Math.max(...xs)
  const minY = Math.min(...ys)
  const maxY = Math.max(...ys)

  const centerX = (minX + maxX) / 2
  const centerY = (minY + maxY) / 2

  const zoom = 0.75
  return {
    x: -centerX * zoom + 600,
    y: -centerY * zoom + 200,
    zoom,
  }
}

// ─── Main layout API ──────────────────────────────────────────────────────────

/**
 * Computes node positions and viewport for the given cue/effect graph.
 * Does not touch the file system. Returns empty object if no nodes.
 */
export function layoutGraph(
  graphId: string,
  nodes: GraphNodesInput,
  connections: ConnectionInput[] | undefined,
  existingPositions: NodePositions = {},
): LayoutResult | Record<string, never> {
  const nodeMap = collectNodes(nodes)
  if (nodeMap.size === 0) return {}

  const noteIds = [...nodeMap.entries()].filter(([, m]) => m.type === 'notes').map(([id]) => id)
  const noteSet = new Set(noteIds)
  const graphNodeMap = new Map([...nodeMap.entries()].filter(([id]) => !noteSet.has(id)))

  const { outEdges, inEdges } = buildGraph(connections, graphNodeMap)
  const tree = buildTree(graphNodeMap, outEdges, inEdges)
  const positions = placeTrees(tree.roots, graphNodeMap, tree)

  for (const id of Object.keys(positions)) {
    const rng = makeRng(hashStr(graphId + id))
    const { dx, dy } = jitter(rng, JITTER_X, JITTER_Y)
    positions[id] = { x: positions[id].x + dx, y: positions[id].y + dy }
  }

  const firstRoot = [...tree.roots].sort(
    (a, b) => (positions[a]?.x ?? 0) - (positions[b]?.x ?? 0),
  )[0]
  placeNotes(noteIds, positions, existingPositions, firstRoot)

  return { nodePositions: positions, viewport: computeViewport(positions) }
}
