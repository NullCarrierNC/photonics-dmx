import { describe, expect, it } from '@jest/globals'
import { readFileSync } from 'fs'
import { resolve } from 'path'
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
): NodePositions {
  const result = layoutGraph('test', nodes, connections, existing)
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

  it('survives a connection loop', () => {
    const nodes = { events: [event('e')], logic: [config('a'), config('b')] }
    const p = layout(nodes, [...chain('e', 'a', 'b'), { from: 'b', to: 'a' }])

    expect(p.b.y).toBeGreaterThan(p.a.y)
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
