/**
 * Graph layout for node cues and effects: where each node sits on the canvas.
 *
 * Shared by the editor's prettify action and the batch tool that lays out the shipped cue
 * libraries. Applies positions in memory only.
 *
 * Every entry node (one nothing connects into, normally an event) heads a tree that reads top to
 * bottom: a single follower straight under its node, parallel followers side by side with the node
 * centred over them, a two-port node's true (or each) side to its left and false (or done) side to
 * its right, and a rejoin under the node its branches forked from. A loop-back connection places
 * nothing, so a loop stays under the node that feeds it. Rows step by node height, and sibling
 * blocks are pushed apart only where they touch.
 *
 * A node several entry trees reach hangs in the first of them, below every feeder the others give
 * it, with its own followers below it.
 *
 * The cue-started and cue-called trees stand at the left in full height. Every other tree is
 * packed to their right in rows of at most SHELF_WIDTH, in event order with each "on" event before
 * its "off". A shelved tree that feeds a node hanging in another shelved tree stands on its row.
 * Notes keep their offset from the nearest node they sat by.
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

/**
 * Where a follower stands under its node: left (true/each), mid (no port) or right
 * (false/done).
 */
type Side = 'left' | 'mid' | 'right'

function sideOf(fromPort: string | undefined): Side {
  if (fromPort && LEFT_PORTS.has(fromPort)) return 'left'
  if (fromPort && RIGHT_PORTS.has(fromPort)) return 'right'
  return 'mid'
}

interface EdgeEnd {
  to: string
  side: Side
}
interface EdgeFrom {
  from: string
  side: Side
}

/**
 * Each node's outgoing connections in connection order, one per target. A target a two-port node
 * reaches from both sides runs either way, so it stands in the middle.
 */
function buildGraph(
  connections: ConnectionInput[] | undefined,
  nodeMap: Map<string, NodeMeta>,
): Map<string, EdgeEnd[]> {
  const outEdges = new Map<string, EdgeEnd[]>()
  for (const id of nodeMap.keys()) outEdges.set(id, [])

  for (const { from, to, fromPort } of connections ?? []) {
    if (!nodeMap.has(from) || !nodeMap.has(to) || from === to) continue
    const edges = outEdges.get(from)!
    const known = edges.find((e) => e.to === to)
    if (!known) edges.push({ to, side: sideOf(fromPort) })
    else if (known.side !== sideOf(fromPort)) known.side = 'mid'
  }

  return outEdges
}

// ─── Tree building ────────────────────────────────────────────────────────────

/**
 * Where each node hangs in its tree. A node with one feeder in its tree is a child of that node
 * on that port. A node several branches rejoin at hangs below the nearest node every one of those
 * branches passes through, a row below any earlier rejoin one of them passes through.
 */
interface TreeShape {
  roots: string[]
  /** Followers by the side they stand on. */
  children: Map<string, Record<Side, string[]>>
  /** Rows of merge nodes that sit below a node, after all its followers. */
  below: Map<string, string[][]>
  /** The root of the tree each node hangs in. */
  treeOf: Map<string, string>
  /** A node's feeders in trees walked after its own, which hold it down below them. */
  crossFeeders: Map<string, string[]>
}

/** What a walk from the roots finds: each node's feeders and an order with feeders first. */
interface Walk {
  roots: string[]
  /** Connections that feed a node, the one that first reached it first. Loop-backs are left out. */
  feeders: Map<string, EdgeFrom[]>
  /** Every node after the nodes that feed it. */
  order: string[]
  /** When each node was first reached. */
  reached: Map<string, number>
}

/**
 * Walks the graph depth first from each entry node (one nothing connects into), in tree order and
 * then connection order. A connection to a node still on the walk's path closes a loop. Nodes
 * only a loop leads to are walked from the first of them in node order, which becomes a root.
 */
function walkGraph(nodeMap: Map<string, NodeMeta>, outEdges: Map<string, EdgeEnd[]>): Walk {
  const fed = new Set([...outEdges.values()].flatMap((edges) => edges.map((e) => e.to)))
  const entries = [...nodeMap.keys()].filter((id) => !fed.has(id)).sort(byTreeOrder(nodeMap))
  const roots: string[] = []
  const feeders = new Map<string, EdgeFrom[]>([...nodeMap.keys()].map((id) => [id, []]))
  const reached = new Map<string, number>()
  const onPath = new Set<string>()
  const finished: string[] = []

  const enter = (id: string): { id: string; next: number } => {
    reached.set(id, reached.size)
    onPath.add(id)
    return { id, next: 0 }
  }
  const walkFrom = (root: string): void => {
    roots.push(root)
    const path = [enter(root)]
    while (path.length > 0) {
      const top = path[path.length - 1]
      const edge = outEdges.get(top.id)![top.next++]
      if (!edge) {
        path.pop()
        onPath.delete(top.id)
        finished.push(top.id)
      } else if (!onPath.has(edge.to)) {
        feeders.get(edge.to)!.push({ from: top.id, side: edge.side })
        if (!reached.has(edge.to)) path.push(enter(edge.to))
      }
    }
  }
  for (const id of entries) walkFrom(id)
  for (const id of nodeMap.keys()) if (!reached.has(id)) walkFrom(id)

  return { roots, feeders, order: finished.reverse(), reached }
}

function buildTree(nodeMap: Map<string, NodeMeta>, outEdges: Map<string, EdgeEnd[]>): TreeShape {
  const { roots, feeders, order, reached } = walkGraph(nodeMap, outEdges)
  const rootSet = new Set(roots)
  const parent = new Map<string, string>()
  const treeOf = new Map<string, string>()
  const children = new Map<string, Record<Side, string[]>>()
  const below = new Map<string, string[][]>()
  const crossFeeders = new Map<string, string[]>()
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
    if (rootSet.has(id)) {
      treeOf.set(id, id)
      continue
    }
    // A node hangs in the tree that first reached it. Feeders from other trees only hold it down.
    const tree = treeOf.get(feeders.get(id)![0].from)!
    const own = feeders.get(id)!.filter((e) => treeOf.get(e.from) === tree)
    const cross = feeders.get(id)!.flatMap((e) => (treeOf.get(e.from) === tree ? [] : [e.from]))
    if (cross.length > 0) crossFeeders.set(id, cross)
    treeOf.set(id, tree)
    if (own.length === 1) {
      const { from, side } = own[0]
      parent.set(id, from)
      children.get(from)![side].push(id)
      continue
    }
    const chains = own.map((e) => ancestors(e.from))
    const anchor = chains[0].find((a) => chains.every((chain) => chain.includes(a)))!
    parent.set(id, anchor)
    const rows = below.get(anchor) ?? []
    below.set(anchor, rows)
    // One row below the last earlier rejoin that any of the branches passes through.
    let row = 0
    rows.forEach((merges, i) => {
      if (merges.some((m) => chains.some((chain) => chain.includes(m)))) row = i + 1
    })
    if (row === rows.length) rows.push([])
    rows[row].push(id)
  }

  // Siblings stand in the order the walk reached them, which is connection order.
  const byReach = (a: string, b: string): number => reached.get(a)! - reached.get(b)!
  for (const slot of children.values()) for (const list of Object.values(slot)) list.sort(byReach)
  for (const rows of below.values()) for (const row of rows) row.sort(byReach)

  return { roots, children, below, treeOf, crossFeeders }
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

/** A laid-out subtree: rects relative to its own centre line (x = 0), y in its tree's frame. */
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

function shifted(block: Block, dx: number): Rect[] {
  return block.rects.map((r) => ({ ...r, x: r.x + dx }))
}

/** Offsets that stand blocks side by side on one row, each only as far right as it needs. */
function packRow(blocks: Block[]): number[] {
  const offsets: number[] = []
  const placed: Rect[] = []
  for (const block of blocks) {
    const needed = clearanceOffset(placed, block, SIBLING_GAP)
    const offset = Math.max(Number.isFinite(needed) ? needed : 0, offsets.at(-1) ?? 0)
    offsets.push(offset)
    placed.push(...shifted(block, offset))
  }
  return offsets
}

/** The lowest a node may stand in its tree's frame: below every feeder another tree gives it. */
type Floor = (id: string) => number

/** Lays out the subtree under `id`, its node at `top` unless its floor holds it lower. */
function layoutBlock(
  id: string,
  top: number,
  nodeMap: Map<string, NodeMeta>,
  tree: TreeShape,
  floor: Floor,
): Block {
  const { w, h } = estimateNodeSize(nodeMap.get(id)!)
  const y = Math.max(top, floor(id))
  const rects: Rect[] = [{ id, x: -w / 2, y, w, h }]
  let bottom = y + h

  const slot = tree.children.get(id) ?? { left: [], mid: [], right: [] }
  const ordered = [...slot.left, ...slot.mid, ...slot.right].map((c) =>
    layoutBlock(c, y + h + ROW_GAP, nodeMap, tree, floor),
  )

  if (ordered.length > 0) {
    const offsets = packRow(ordered)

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

    ordered.forEach((block, i) => {
      rects.push(...shifted(block, offsets[i] - centre))
      bottom = Math.max(bottom, block.bottom)
    })
  }

  // The nodes this node's branches rejoin at sit centred under everything above, side by side,
  // each row of them below the one before.
  for (const row of tree.below.get(id) ?? []) {
    const rowTop = bottom + ROW_GAP
    const merges = row.map((m) => layoutBlock(m, rowTop, nodeMap, tree, floor))
    const offsets = packRow(merges)
    const centre = (offsets[0] + offsets[offsets.length - 1]) / 2
    merges.forEach((block, i) => {
      rects.push(...shifted(block, offsets[i] - centre))
      bottom = Math.max(bottom, block.bottom)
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

/** Orders tree roots by event kind, then by name with each "off" after its "on", then by id. */
function byTreeOrder(nodeMap: Map<string, NodeMeta>): (a: string, b: string) => number {
  return (a, b) => {
    const ma = nodeMap.get(a)
    const mb = nodeMap.get(b)
    return (
      eventOrder(ma) - eventOrder(mb) ||
      eventSortName(ma).localeCompare(eventSortName(mb)) ||
      a.localeCompare(b)
    )
  }
}

function isLifecycle(meta: NodeMeta | undefined): boolean {
  return meta?.type === 'event' && LIFECYCLE_EVENTS.has(meta.eventType ?? '')
}

/**
 * Places every tree: lifecycle trees side by side at the left, the rest in shelf rows to their
 * right. A node's feeders in other trees stand in trees walked after its own, so the trees of a
 * shelf unit, and the lifecycle trees after every shelf row, are laid out last walked first.
 * Returns each node's top-left position.
 */
function placeTrees(nodeMap: Map<string, NodeMeta>, tree: TreeShape): NodePositions {
  const sortedRoots = [...tree.roots].sort(byTreeOrder(nodeMap))
  const positions: NodePositions = {}
  const place = (rects: Rect[], dx: number, dy: number): void => {
    for (const r of rects) positions[r.id] = { x: r.x + dx, y: r.y + dy }
  }

  // Each laid-out node's top, from its unit's row top while laid out, then on the canvas.
  const tops = new Map<string, number>()
  const floor: Floor = (id) => {
    let lowest = -Infinity
    for (const from of tree.crossFeeders.get(id) ?? []) {
      const top = tops.get(from)
      if (top === undefined) continue
      lowest = Math.max(lowest, top + estimateNodeSize(nodeMap.get(from)!).h + ROW_GAP)
    }
    return lowest
  }
  const walked = new Map(tree.roots.map((root, i) => [root, i]))
  const layoutFrame = (roots: string[]): Map<string, Block> => {
    const blocks = new Map<string, Block>()
    for (const root of [...roots].sort((a, b) => walked.get(b)! - walked.get(a)!)) {
      const block = layoutBlock(root, 0, nodeMap, tree, floor)
      for (const r of block.rects) tops.set(r.id, r.y)
      blocks.set(root, block)
    }
    return blocks
  }

  const lifecycle = sortedRoots.filter((id) => isLifecycle(nodeMap.get(id)))
  const others = sortedRoots.filter((id) => !isLifecycle(nodeMap.get(id)))

  // Shelf rows run from x = 0 here and move right of the lifecycle trees once those are placed.
  const shelf: Array<{ rects: Rect[]; dx: number; dy: number }> = []
  let x = 0
  let rowTop = 0
  let rowBottom = 0
  for (const unit of shelfUnits(others, nodeMap, tree)) {
    const blocks = layoutFrame(unit)
    const widths = unit.map((root) => {
      const b = bounds(blocks.get(root)!.rects)
      return b.maxX - b.minX
    })
    const unitWidth = widths.reduce((sum, w) => sum + w, 0) + TREE_GAP * (unit.length - 1)
    if (x > 0 && x + unitWidth > SHELF_WIDTH) {
      x = 0
      rowTop = rowBottom + SHELF_ROW_GAP
    }
    unit.forEach((root, i) => {
      const block = blocks.get(root)!
      shelf.push({ rects: block.rects, dx: x - bounds(block.rects).minX, dy: rowTop })
      for (const r of block.rects) tops.set(r.id, r.y + rowTop)
      rowBottom = Math.max(rowBottom, rowTop + block.bottom)
      x += widths[i] + (i < unit.length - 1 ? TREE_GAP : UNIT_GAP)
    })
  }

  const lifecycleBlocks = layoutFrame(lifecycle)
  const placedRects: Rect[] = []
  let shelfX = 0
  for (const root of lifecycle) {
    const block = lifecycleBlocks.get(root)!
    const needed = clearanceOffset(placedRects, block, TREE_GAP)
    const dx = Number.isFinite(needed) ? needed : 0
    const dxAligned = placedRects.length === 0 ? -bounds(block.rects).minX : dx
    place(block.rects, dxAligned, 0)
    placedRects.push(...shifted(block, dxAligned))
    shelfX = Math.max(shelfX, bounds(placedRects).maxX + SHELF_INDENT)
  }
  for (const { rects, dx, dy } of shelf) place(rects, shelfX + dx, dy)

  return positions
}

/**
 * Groups the shelved trees into units that stand side by side on one row: an "on" event with its
 * "off", and a tree with each tree whose nodes it feeds. A unit stands where its first tree would.
 */
function shelfUnits(roots: string[], nodeMap: Map<string, NodeMeta>, tree: TreeShape): string[][] {
  const unitOf = roots.map((_, i) => i)
  const find = (i: number): number => (unitOf[i] === i ? i : (unitOf[i] = find(unitOf[i])))
  const join = (a: number, b: number): void => {
    const [first, second] = [find(a), find(b)].sort((p, q) => p - q)
    unitOf[second] = first
  }

  for (let i = 0; i + 1 < roots.length; i++) {
    if (offPartnerOf(nodeMap.get(roots[i])) === nodeMap.get(roots[i + 1])?.eventType) {
      join(i, i + 1)
      i++
    }
  }
  const index = new Map(roots.map((root, i) => [root, i]))
  for (const [id, feeders] of tree.crossFeeders) {
    const own = index.get(tree.treeOf.get(id)!)
    for (const from of feeders) {
      const other = index.get(tree.treeOf.get(from)!)
      if (own !== undefined && other !== undefined) join(own, other)
    }
  }

  const units = new Map<number, string[]>()
  roots.forEach((root, i) => units.set(find(i), [...(units.get(find(i)) ?? []), root]))
  return [...units.values()]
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

  const tree = buildTree(graphNodeMap, buildGraph(connections, graphNodeMap))
  const positions = placeTrees(graphNodeMap, tree)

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
