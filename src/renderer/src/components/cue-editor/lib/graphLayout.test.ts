import { describe, expect, it } from '@jest/globals'
import { readdirSync, readFileSync } from 'fs'
import { join, resolve } from 'path'
import { estimateNodeSize, layoutGraph, type NodePositions } from './graphLayout'

const ROW_GAP = 12
const JITTER_X = 12
const JITTER_Y = ROW_GAP / 4
const BRANCH_OFFSET = 140

type Nodes = Parameters<typeof layoutGraph>[1]
type Connections = NonNullable<Parameters<typeof layoutGraph>[2]>

function layout(
  nodes: Nodes,
  connections: Connections,
  existing: NodePositions = {},
  graphId = 'test',
): NodePositions {
  const result = layoutGraph(graphId, nodes, connections, existing)
  if (!('nodePositions' in result)) throw new Error('expected a layout')
  return result.nodePositions
}

const event = (id: string, eventType = 'cue-started') => ({ id, type: 'event', eventType })
const config = (id: string) => ({ id, type: 'logic', logicType: 'config-data' })
const cond = (id: string) => ({ id, type: 'logic', logicType: 'conditional' })
const action = (id: string) => ({ id, type: 'action' })
const chain = (...ids: string[]): Connections => ids.slice(1).map((to, i) => ({ from: ids[i], to }))

/** The centre line of a node, which the layout aligns. */
function centreX(p: NodePositions, id: string, meta: { type: string; logicType?: string }): number {
  return p[id].x + estimateNodeSize(meta).w / 2
}

describe('layoutGraph', () => {
  it('stacks a chain straight down, each row below the height of the node above it', () => {
    const nodes = {
      events: [event('e1', 'audio-trigger')],
      logic: [config('l1')],
      actions: [action('a1')],
    }
    const p = layout(nodes, chain('e1', 'l1', 'a1'))

    expect(p.l1.y - p.e1.y).toBeGreaterThanOrEqual(132 + ROW_GAP - 2 * JITTER_Y)
    expect(p.l1.y - p.e1.y).toBeLessThanOrEqual(132 + ROW_GAP + 2 * JITTER_Y)
    expect(p.a1.y - p.l1.y).toBeGreaterThanOrEqual(96 + ROW_GAP - 2 * JITTER_Y)
    expect(p.a1.y - p.l1.y).toBeLessThanOrEqual(96 + ROW_GAP + 2 * JITTER_Y)
    const eventMid = centreX(p, 'e1', { type: 'event' })
    expect(Math.abs(centreX(p, 'l1', config('l1')) - eventMid)).toBeLessThanOrEqual(2 * JITTER_X)
    expect(Math.abs(centreX(p, 'a1', action('a1')) - eventMid)).toBeLessThanOrEqual(2 * JITTER_X)
  })

  it('centres a conditional between its true branch on the left and its false branch on the right', () => {
    const nodes = {
      events: [event('e')],
      logic: [cond('if'), config('yes'), config('no')],
    }
    const p = layout(nodes, [
      { from: 'e', to: 'if' },
      { from: 'if', to: 'yes', fromPort: 'true' },
      { from: 'if', to: 'no', fromPort: 'false' },
    ])

    const ifMid = centreX(p, 'if', cond('if'))
    const yesMid = centreX(p, 'yes', config('yes'))
    const noMid = centreX(p, 'no', config('no'))
    expect(yesMid).toBeLessThanOrEqual(ifMid - BRANCH_OFFSET + 2 * JITTER_X)
    expect(noMid).toBeGreaterThanOrEqual(ifMid + BRANCH_OFFSET - 2 * JITTER_X)
    expect(Math.abs((yesMid + noMid) / 2 - ifMid)).toBeLessThanOrEqual(2 * JITTER_X)
    expect(Math.abs(p.yes.y - p.no.y)).toBeLessThanOrEqual(2 * JITTER_Y)
  })

  it('puts a lone true branch to the left and a lone false branch to the right', () => {
    const nodes = {
      events: [event('e')],
      logic: [cond('a'), config('yes'), cond('b'), config('no')],
    }
    const p = layout(nodes, [
      { from: 'e', to: 'a' },
      { from: 'a', to: 'yes', fromPort: 'true' },
      { from: 'a', to: 'b', fromPort: 'false' },
      { from: 'b', to: 'no', fromPort: 'false' },
    ])

    expect(centreX(p, 'yes', config('yes'))).toBeLessThan(centreX(p, 'a', cond('a')))
    expect(centreX(p, 'no', config('no'))).toBeGreaterThanOrEqual(
      centreX(p, 'b', cond('b')) + BRANCH_OFFSET - 2 * JITTER_X,
    )
  })

  it('stands a node a conditional reaches from both sides under it, between its branches', () => {
    const nodes = {
      events: [event('e')],
      logic: [cond('if'), config('yes'), config('either'), config('no')],
    }
    const p = layout(nodes, [
      { from: 'e', to: 'if' },
      { from: 'if', to: 'either', fromPort: 'true' },
      { from: 'if', to: 'either', fromPort: 'false' },
      { from: 'if', to: 'yes', fromPort: 'true' },
      { from: 'if', to: 'no', fromPort: 'false' },
    ])

    const eitherMid = centreX(p, 'either', config('either'))
    expect(Math.abs(eitherMid - centreX(p, 'if', cond('if')))).toBeLessThanOrEqual(2 * JITTER_X)
    expect(centreX(p, 'yes', config('yes'))).toBeLessThan(eitherMid)
    expect(centreX(p, 'no', config('no'))).toBeGreaterThan(eitherMid)
    expect(Math.abs(p.either.y - p.yes.y)).toBeLessThanOrEqual(2 * JITTER_Y)
  })

  it('sits a node two branches rejoin at under the node they forked from, below both', () => {
    const nodes = {
      events: [event('e')],
      logic: [cond('if'), config('yes'), config('no1'), config('no2'), config('join')],
    }
    const p = layout(nodes, [
      { from: 'e', to: 'if' },
      { from: 'if', to: 'yes', fromPort: 'true' },
      { from: 'if', to: 'no1', fromPort: 'false' },
      ...chain('no1', 'no2', 'join'),
      { from: 'yes', to: 'join' },
    ])

    expect(
      Math.abs(centreX(p, 'join', config('join')) - centreX(p, 'if', cond('if'))),
    ).toBeLessThanOrEqual(2 * JITTER_X)
    expect(p.join.y).toBeGreaterThanOrEqual(p.no2.y + 96 + ROW_GAP - 2 * JITTER_Y)
  })

  it('spreads parallel followers side by side with the node centred over them', () => {
    const nodes = {
      events: [event('e')],
      actions: [action('a'), action('b'), action('c')],
    }
    const p = layout(nodes, [
      { from: 'e', to: 'a' },
      { from: 'e', to: 'b' },
      { from: 'e', to: 'c' },
    ])

    expect(p.a.x + 180).toBeLessThan(p.b.x)
    expect(p.b.x + 180).toBeLessThan(p.c.x)
    const eMid = centreX(p, 'e', { type: 'event' })
    expect(Math.abs(centreX(p, 'b', action('b')) - eMid)).toBeLessThanOrEqual(2 * JITTER_X)
  })

  it('stands the cue-started tree at the left and shelves other event trees to its right in rows', () => {
    const ids = [1, 2, 3, 4]
    const nodes = {
      events: [
        event('start'),
        ...ids.flatMap((n) => [
          event(`off-${n}`, `star-power-${n}-off`),
          event(`on-${n}`, `star-power-${n}-on`),
        ]),
      ],
      logic: Array.from({ length: 12 }, (_, i) => config(`l${i}`)),
      actions: ids.map((n) => action(`fade-${n}`)),
    }
    const connections = [
      ...chain('start', 'l0', 'l1', 'l2', 'l3', 'l4', 'l5', 'l6', 'l7', 'l8', 'l9', 'l10', 'l11'),
      ...ids.flatMap((n) => [{ from: `off-${n}`, to: `fade-${n}` }]),
    ]
    const p = layout(nodes, connections)

    const startRight = p.start.x + 160
    for (const n of ids) {
      expect(p[`on-${n}`].x).toBeGreaterThan(startRight)
      expect(p[`off-${n}`].x).toBeGreaterThan(p[`on-${n}`].x)
    }
    // Eight trees do not fit one row, so the later players wrap under the earlier ones.
    expect(p['on-3'].y).toBeGreaterThan(p['on-1'].y + 100)
    expect(Math.abs(p['on-3'].x - p['on-1'].x)).toBeLessThanOrEqual(2 * JITTER_X)
    expect(p['on-4'].y).toBeGreaterThan(p['fade-1'].y + 128)
  })

  it('keeps a note beside the node it sat nearest', () => {
    const nodes = {
      events: [event('e')],
      logic: [config('l')],
      notes: [{ id: 'n', type: 'notes' }],
    }
    const existing = {
      e: { x: 500, y: 500 },
      l: { x: 500, y: 700 },
      n: { x: 530, y: 320 },
    }
    const p = layout(nodes, chain('e', 'l'), existing)

    expect(p.n.x - p.e.x).toBeCloseTo(30, 5)
    expect(p.n.y - p.e.y).toBeCloseTo(-180, 5)
  })

  it('places a note with no position above the first tree', () => {
    const nodes = {
      events: [event('e')],
      notes: [{ id: 'n', type: 'notes' }],
    }
    const p = layout(nodes, [])

    expect(p.n.y).toBeLessThan(p.e.y - 100)
  })

  it('keeps a loop and the nodes after it under the node that feeds the loop', () => {
    const nodes = { events: [event('e')], logic: [config('z'), config('y'), config('b')] }
    const p = layout(nodes, [...chain('e', 'z', 'y', 'z'), { from: 'z', to: 'b' }])

    expect(p.y.y).toBeGreaterThanOrEqual(p.z.y + 96 + ROW_GAP - 2 * JITTER_Y)
    expect(p.b.y).toBeGreaterThanOrEqual(p.z.y + 96 + ROW_GAP - 2 * JITTER_Y)
    const zMid = centreX(p, 'z', config('z'))
    expect(centreX(p, 'y', config('y'))).toBeLessThan(zMid)
    expect(centreX(p, 'b', config('b'))).toBeGreaterThan(zMid)
  })

  it('lays out a repeated connection as one', () => {
    const nodes = { events: [event('e')], actions: [action('b'), action('c'), action('d')] }
    const once = chain('e', 'b')
    const rest = [...chain('e', 'c', 'd')]
    expect(layout(nodes, [...once, ...once, ...rest])).toEqual(layout(nodes, [...once, ...rest]))
  })

  it('lays out the bundled Star Power cue as it is stored', () => {
    const file = resolve(
      __dirname,
      '../../../../../../resources/defaults/node-data/cues/yarg/yarg-stagekit.json',
    )
    const library = JSON.parse(readFileSync(file, 'utf-8')) as {
      cues: Array<{
        id: string
        nodes: Nodes
        connections: Connections
        layout: { nodePositions: NodePositions }
      }>
    }
    const cue = library.cues.find((c) => c.id === 'cue-skv2-star-power')
    if (!cue) throw new Error('the Stage Kit library has no star power cue')
    const p = layout(cue.nodes, cue.connections, cue.layout.nodePositions)
    const id = (suffix: string): string => `${cue.id}-${suffix}`

    const near = (a: string, b: string): boolean =>
      Math.abs(p[id(a)].x - p[id(b)].x) <= 2 * JITTER_X + 20
    // The build chain reads straight down from cue-started to the first split test, the back-row
    // test and the player sets.
    for (const suffix of ['players', 'front-count', 'back-count', 'front-groups', 'front-1']) {
      expect(near(suffix, 'start')).toBe(true)
    }
    for (const suffix of ['few-back', 'sp1', 'sp4']) expect(near(suffix, 'start')).toBe(true)
    // Each split test's false branch steps right to the next test, its true branch reading that
    // split down to the left of the next test.
    for (const [row, short] of [
      ['front', 'f'],
      ['back', 'b'],
    ]) {
      for (const n of [1, 2]) {
        expect(p[id(`${row}-${n + 1}`)].x).toBeGreaterThan(p[id(`${row}-${n}`)].x)
        expect(p[id(`${short}${n}-1`)].x).toBeLessThan(p[id(`${row}-${n + 1}`)].x)
        expect(p[id(`${short}${n}-1`)].y).toBeGreaterThan(p[id(`${row}-${n}`)].y)
      }
      expect(p[id(`${short}4-1`)].x).toBeGreaterThan(p[id(`${row}-3`)].x)
    }
    // The back-row test sits below every front split, and the player sets below every back split.
    expect(p[id('few-back')].y).toBeGreaterThan(p[id('f4-4')].y)
    expect(p[id('sp1')].y).toBeGreaterThan(p[id('b4-4')].y)
    // Each player's on chain stands left of its off chain, players 1 and 2 on the first shelf
    // row and 3 and 4 below them.
    for (const n of [1, 2, 3, 4]) {
      expect(p[id(`off-${n}`)].x).toBeGreaterThan(p[id(`on-${n}`)].x)
      expect(p[id(`on-${n}`)].x).toBeGreaterThan(p[id('b4-1')].x + 200)
    }
    expect(Math.abs(p[id('on-3')].x - p[id('on-1')].x)).toBeLessThanOrEqual(2 * JITTER_X)
    expect(p[id('on-3')].y).toBeGreaterThan(p[id('fade-1')].y)
    // Every position lands within 100 px of the stored one.
    for (const [node, was] of Object.entries(cue.layout.nodePositions)) {
      expect(Math.hypot(p[node].x - was.x, p[node].y - was.y)).toBeLessThan(100)
    }
  })
})

type RawNode = {
  id: string
  type: string
  eventType?: string
  logicType?: string
  parameterValues?: Record<string, unknown>
}
interface Graph {
  id: string
  nodes: Record<string, RawNode[]>
  connections: Connections
}

function bundledGraphs(): Array<[string, Graph]> {
  const root = resolve(__dirname, '../../../../../../resources/defaults/node-data')
  const graphs: Array<[string, Graph]> = []
  for (const kind of ['cues', 'effects'] as const) {
    for (const mode of readdirSync(join(root, kind)).sort()) {
      const dir = join(root, kind, mode)
      for (const file of readdirSync(dir)
        .filter((f) => f.endsWith('.json'))
        .sort()) {
        const library: Record<string, Graph[] | undefined> = JSON.parse(
          readFileSync(join(dir, file), 'utf-8'),
        )
        for (const graph of library[kind] ?? []) graphs.push([`${mode}/${file} ${graph.id}`, graph])
      }
    }
  }
  return graphs
}

/**
 * What a layout must never do, as one line per breach: two node boxes overlapping, a connection
 * that does not run down to a lower row (loop-backs aside), a node an entry reaches sitting level
 * with or above that entry, or a second run placing a node elsewhere.
 */
function layoutBreaches(graph: Graph): string[] {
  const p = layout(graph.nodes, graph.connections, {}, graph.id)
  const nodes = new Map<string, RawNode>()
  for (const list of Object.values(graph.nodes)) {
    for (const n of list) if (n.type !== 'notes') nodes.set(n.id, n)
  }
  const box = (id: string): { x: number; y: number; w: number; h: number } => {
    const n = nodes.get(id)!
    const size = estimateNodeSize({ ...n, paramCount: Object.keys(n.parameterValues ?? {}).length })
    return { ...p[id], ...size }
  }
  const breaches: string[] = []

  const ids = [...nodes.keys()]
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const a = box(ids[i])
      const b = box(ids[j])
      if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) {
        breaches.push(`${ids[i]} overlaps ${ids[j]}`)
      }
    }
  }

  // A walk from the entries in connection order: a connection back to a node still on the path
  // is a loop, every other one runs forward.
  const out = new Map<string, string[]>(ids.map((id) => [id, []]))
  const fed = new Set<string>()
  for (const { from, to } of graph.connections) {
    if (from === to || !nodes.has(from) || !nodes.has(to)) continue
    out.get(from)!.push(to)
    fed.add(to)
  }
  const entries = ids.filter((id) => !fed.has(id))
  const state = new Map<string, 'open' | 'done'>()
  const forward: Array<[string, string]> = []
  const walk = (from: string): void => {
    state.set(from, 'open')
    for (const to of out.get(from)!) {
      if (state.get(to) === 'open') continue
      forward.push([from, to])
      if (!state.has(to)) walk(to)
    }
    state.set(from, 'done')
  }
  for (const id of [...entries, ...ids]) if (!state.has(id)) walk(id)

  for (const [from, to] of forward) {
    if (p[to].y < p[from].y + box(from).h) breaches.push(`${from} -> ${to} does not run down`)
  }
  for (const entry of entries) {
    const reached = new Set<string>()
    const stack = [entry]
    while (stack.length > 0) {
      for (const to of out.get(stack.pop()!)!) {
        if (reached.has(to)) continue
        reached.add(to)
        stack.push(to)
      }
    }
    for (const id of reached) {
      if (id !== entry && p[id].y < p[entry].y + box(entry).h) {
        breaches.push(`${id} is not below ${entry}, which reaches it`)
      }
    }
  }

  if (JSON.stringify(layout(graph.nodes, graph.connections, {}, graph.id)) !== JSON.stringify(p)) {
    breaches.push('a second layout differs')
  }
  return breaches
}

const shapes: Array<[string, Graph]> = [
  [
    'a loop through a delay with a tail after it',
    // Editor-style ids, sorting against the order the loop runs in.
    {
      id: 'loop',
      nodes: {
        events: [event('event-e1b2c3d4')],
        actions: [action('action-f3a9e0c2'), action('action-7b41d8aa'), action('action-21c07f5e')],
        logic: [{ id: 'logic-9a6e5b13', type: 'logic', logicType: 'delay' }],
      },
      connections: [
        ...chain('event-e1b2c3d4', 'action-f3a9e0c2', 'logic-9a6e5b13', 'action-f3a9e0c2'),
        ...chain('action-f3a9e0c2', 'action-7b41d8aa', 'action-21c07f5e'),
      ],
    },
  ],
  [
    'a rejoin fed through an earlier rejoin',
    {
      id: 'rejoins',
      nodes: { events: [event('s')], logic: ['A', 'B', 'C', 'M0', 'D', 'E', 'M1'].map(config) },
      connections: [
        ...chain('s', 'A', 'B', 'M0', 'D', 'M1'),
        ...chain('A', 'C', 'M0'),
        ...chain('A', 'E', 'M1'),
      ],
    },
  ],
  [
    'nested conditionals rejoining at one node',
    {
      id: 'nested',
      nodes: {
        events: [event('s')],
        logic: [cond('c1'), cond('c2'), ...['t1', 't2', 'f2', 'J'].map(config)],
      },
      connections: [
        { from: 's', to: 'c1' },
        { from: 'c1', to: 't1', fromPort: 'true' },
        { from: 'c1', to: 'c2', fromPort: 'false' },
        { from: 'c2', to: 't2', fromPort: 'true' },
        { from: 'c2', to: 'f2', fromPort: 'false' },
        ...chain('t1', 'J'),
        ...chain('t2', 'J'),
        ...chain('f2', 'J'),
      ],
    },
  ],
  [
    'a node two event trees reach',
    {
      id: 'two-trees',
      nodes: { events: [event('s'), event('b', 'beat')], actions: ['shared', 'tail'].map(action) },
      connections: [...chain('b', 'shared', 'tail'), ...chain('s', 'shared')],
    },
  ],
  [
    'a node the cue-started tree reaches before a longer event tree does',
    {
      id: 'shared-deep',
      nodes: { events: [event('s'), event('m', 'measure')], actions: ['a', 'b', 'c'].map(action) },
      connections: [...chain('s', 'c'), ...chain('m', 'a', 'b', 'c')],
    },
  ],
  [
    'a node two event trees share, with followers of its own',
    {
      id: 'shared-followers',
      nodes: {
        events: [event('s'), event('m', 'measure')],
        actions: ['a', 'b', 'c', 'd', 'e'].map(action),
      },
      connections: [...chain('s', 'c', 'd', 'e'), ...chain('m', 'a', 'b', 'c')],
    },
  ],
  [
    'a node three event trees share',
    {
      id: 'shared-three',
      nodes: {
        events: [event('s'), event('k', 'beat'), event('m', 'measure')],
        actions: ['k1', 'm1', 'm2', 'm3', 'c', 'd'].map(action),
      },
      connections: [
        ...chain('s', 'c', 'd'),
        ...chain('k', 'k1', 'c'),
        ...chain('m', 'm1', 'm2', 'm3', 'c'),
      ],
    },
  ],
  [
    'a node two shelved event trees share',
    {
      id: 'shared-shelf',
      nodes: {
        events: [event('k', 'beat'), event('m', 'measure')],
        actions: ['a', 'b', 'c', 'd'].map(action),
      },
      connections: [...chain('k', 'c', 'd'), ...chain('m', 'a', 'b', 'c')],
    },
  ],
  [
    'a duplicate connection beside a sibling',
    {
      id: 'duplicate',
      nodes: { events: [event('e')], actions: ['B', 'C', 'C2'].map(action) },
      connections: [...chain('e', 'B'), ...chain('e', 'C', 'C2'), ...chain('e', 'B')],
    },
  ],
  [
    'a deep chain',
    {
      id: 'deep',
      nodes: {
        events: [event('n0')],
        logic: Array.from({ length: 400 }, (_, i) => config(`n${400 - i}`)),
      },
      connections: chain(...Array.from({ length: 401 }, (_, i) => `n${i}`)),
    },
  ],
]

describe('layoutGraph invariants', () => {
  it('lays out every bundled cue and effect graph cleanly', () => {
    const graphs = bundledGraphs()
    expect(graphs.length).toBeGreaterThan(100)
    expect(
      graphs.flatMap(([name, graph]) => layoutBreaches(graph).map((b) => `${name}: ${b}`)),
    ).toEqual([])
  })

  it.each(shapes)('lays out %s cleanly', (_name, graph) => {
    expect(layoutBreaches(graph)).toEqual([])
  })
})
