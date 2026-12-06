import { describe, expect, it } from '@jest/globals'
import { validateYargNodeCueFile } from '../../../cues/node/schema/validation'
import { detectCycles } from '../../../cues/node/utils/graphCycles'
import { NodeCueCompiler } from '../../../cues/node/compiler/NodeCueCompiler'

const conditional = {
  id: 'X',
  type: 'logic',
  logicType: 'conditional',
  comparator: '<',
  left: { source: 'variable', name: 'counter' },
  right: { source: 'literal', value: 3 },
}
const increment = {
  id: 'M',
  type: 'logic',
  logicType: 'math',
  operator: 'add',
  left: { source: 'variable', name: 'counter' },
  right: { source: 'literal', value: 1 },
  assignTo: 'counter',
}
const reset = {
  id: 'Y',
  type: 'logic',
  logicType: 'math',
  operator: 'add',
  left: { source: 'literal', value: 0 },
  right: { source: 'literal', value: 0 },
  assignTo: 'counter',
}
const beatStep = {
  id: 'Z',
  type: 'action',
  effectType: 'set-color',
  target: {
    groups: { source: 'literal', value: 'front' },
    filter: { source: 'literal', value: 'all' },
  },
  color: {
    name: { source: 'literal', value: 'red' },
    brightness: { source: 'literal', value: 'high' },
  },
  timing: {
    waitForCondition: { source: 'literal', value: 'none' },
    waitForTime: { source: 'literal', value: 0 },
    duration: { source: 'literal', value: 100 },
    waitUntilCondition: { source: 'literal', value: 'beat' },
    waitUntilTime: { source: 'literal', value: 0 },
  },
  layer: { source: 'literal', value: 1 },
}
const delay = {
  id: 'D',
  type: 'logic',
  logicType: 'delay',
  delayTime: { source: 'literal', value: 500 },
}

/** Y seeds the counter, then X, Z and M loop back to X until the counter reaches 3. */
const loopConnections = [
  { from: 'E', to: 'Y' },
  { from: 'Y', to: 'X' },
  { from: 'X', to: 'Z', fromPort: 'true' },
  { from: 'Z', to: 'M' },
  { from: 'M', to: 'X' },
]

const loopFile = (logic: unknown[], connections: unknown[] = loopConnections): unknown => ({
  version: 1,
  mode: 'yarg',
  group: { id: 'loop-group', name: 'Loop group' },
  cues: [
    {
      id: 'loop-cue',
      name: 'Loop cue',
      kind: 'lighting',
      cueType: 'Default',
      style: 'primary',
      variables: [{ name: 'counter', type: 'number', scope: 'cue', initialValue: 0 }],
      nodes: {
        events: [{ id: 'E', type: 'event', eventType: 'cue-started' }],
        actions: [beatStep],
        logic,
      },
      connections,
    },
  ],
})

/** Logic nodes that cannot wait, listed by id. */
const logicNodes = (ids: string[]) => ids.map((id) => ({ id, logicType: 'math' as const }))

const permutations = <T>(items: T[]): T[][] =>
  items.length <= 1
    ? [items]
    : items.flatMap((item, i) =>
        permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]),
      )

describe('graph cycle detection', () => {
  it.each(permutations([reset, conditional, increment]).map((order) => [order.map((n) => n.id)]))(
    'accepts a loop through a waiting action with its logic listed as %j',
    (ids) => {
      const byId = new Map([reset, conditional, increment].map((node) => [node.id, node]))
      const result = validateYargNodeCueFile(loopFile(ids.map((id) => byId.get(id))))
      expect(result.errors).toEqual([])
      expect(result.valid).toBe(true)
    },
  )

  it.each(permutations(['A', 'L1', 'L2']).map((order) => [order]))(
    'reports a logic-only loop beside a loop through an action with nodes ordered %j',
    (order) => {
      const connections = [
        { from: 'A', to: 'L1' },
        { from: 'L1', to: 'A' },
        { from: 'L1', to: 'L2' },
        { from: 'L2', to: 'L1' },
      ]
      const errors = detectCycles(connections, logicNodes(order.filter((id) => id !== 'A')))
      expect(errors).toHaveLength(1)
      expect(errors[0]).toMatch(/^Circular dependency detected: L[12] → L[12] → L[12]$/)
    },
  )

  it('accepts a counter loop that waits on a delay node', () => {
    const result = validateYargNodeCueFile(
      loopFile(
        [delay, increment],
        [
          { from: 'E', to: 'Z' },
          { from: 'E', to: 'D' },
          { from: 'D', to: 'M' },
          { from: 'M', to: 'D' },
        ],
      ),
    )
    expect(result.errors).toEqual([])
    expect(result.valid).toBe(true)
  })

  it('refuses to compile a cue with a logic-only loop that a delay leads into', () => {
    const result = validateYargNodeCueFile(
      loopFile(
        [delay, conditional, increment],
        [
          { from: 'E', to: 'D' },
          { from: 'D', to: 'X' },
          { from: 'X', to: 'M', fromPort: 'true' },
          { from: 'M', to: 'X' },
        ],
      ),
    )
    if (!result.valid) throw new Error(result.errors.join(', '))
    expect(() => NodeCueCompiler.compileCue(result.data.cues[0], 'yarg')).toThrow(
      'Circular dependency detected: X → M → X',
    )
  })

  it('reports each separate logic-only loop', () => {
    const connections = [
      { from: 'L1', to: 'L2' },
      { from: 'L2', to: 'L1' },
      { from: 'L3', to: 'L4' },
      { from: 'L4', to: 'L3' },
    ]
    const errors = detectCycles(connections, logicNodes(['L1', 'L2', 'L3', 'L4']))
    expect(errors).toEqual([
      'Circular dependency detected: L1 → L2 → L1',
      'Circular dependency detected: L3 → L4 → L3',
    ])
  })

  it('reports a logic node wired to itself', () => {
    const errors = detectCycles([{ from: 'L1', to: 'L1' }], logicNodes(['L1']))
    expect(errors).toEqual(['Circular dependency detected: L1 → L1'])
  })

  it('accepts a branch that joins back up without looping', () => {
    const connections = [
      { from: 'L1', to: 'L2' },
      { from: 'L1', to: 'L3' },
      { from: 'L2', to: 'L4' },
      { from: 'L3', to: 'L4' },
    ]
    expect(detectCycles(connections, logicNodes(['L4', 'L3', 'L2', 'L1']))).toEqual([])
  })
})
