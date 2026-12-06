// Controllable monotonic clock: the factory reads this `mock`-prefixed binding on every call, so
// reassigning it moves the gate's notion of "now" deterministically.
let mockNowMs = 0
jest.mock('../../../../../shared/time', () => ({
  monotonicNowMs: () => mockNowMs,
}))

import {
  evaluateLogicNode,
  type LogicNodeEvaluatorContext,
} from '../../../../cues/node/runtime/logicNodeEvaluator'
import type { ExecutionContext } from '../../../../cues/node/runtime/ExecutionContext'
import type { VariableValue } from '../../../../cues/node/runtime/executionTypes'
import type { FrameGateLogicNode } from '../../../../cues/types/nodeCueTypes'
import type { Connection } from '../../../../cues/types/nodeCueTypes'

/** Harness with the two ports wired to distinct target ids so we can read which branch fired. */
function harness(over: Partial<FrameGateLogicNode> = {}) {
  const cueStore = new Map<string, VariableValue>()
  const context = {
    cueLevelVarStore: cueStore,
    groupLevelVarStore: new Map(),
    cueData: {},
  } as unknown as ExecutionContext
  const evalCtx: LogicNodeEvaluatorContext = {
    cueId: 'g:c',
    mode: 'yarg',
    lightManager: {} as never,
    cueLevelVarStore: cueStore,
    groupLevelVarStore: new Map(),
    variableDefinitions: [{ name: 'open_ms', type: 'number', scope: 'cue', initialValue: 0 }],
    executeNode: () => {},
  }
  const edges: Connection[] = [
    { from: 'fg', to: 'fired', fromPort: 'true' },
    { from: 'fg', to: 'idle', fromPort: 'false' },
  ]
  const node: FrameGateLogicNode = {
    id: 'fg',
    type: 'logic',
    logicType: 'frame-gate',
    divisor: { source: 'literal', value: 4 },
    ...over,
  }
  /** Run one frame; returns 'true' if the fired branch was taken, 'false' otherwise. */
  const tick = (): 'true' | 'false' =>
    evaluateLogicNode(node, node.id, edges, context, evalCtx).includes('fired') ? 'true' : 'false'
  return { tick, cueStore }
}

/** Drives the gate at `fps` from t = 0 to t = `durationMs` and counts how often it opens. */
function opensAt(fps: number, durationMs: number, over: Partial<FrameGateLogicNode>): number {
  const { tick } = harness(over)
  let opens = 0
  for (let frame = 0; (frame * 1000) / fps <= durationMs; frame++) {
    mockNowMs = (frame * 1000) / fps
    if (tick() === 'true') opens++
  }
  return opens
}

const msGate = (periodMs: number, extra: Partial<FrameGateLogicNode> = {}) => ({
  timeBase: 'ms' as const,
  divisor: { source: 'literal' as const, value: periodMs },
  ...extra,
})

beforeEach(() => {
  mockNowMs = 0
})

describe('frame-gate logic node', () => {
  it('counts reaches whatever time passes between them', () => {
    const { tick } = harness()
    const times = [0, 5, 900, 910, 911, 3000, 3001, 9000]
    const fired = times.map((t) => {
      mockNowMs = t
      return tick()
    })
    expect(fired).toEqual(['false', 'false', 'false', 'true', 'false', 'false', 'false', 'true'])
  })

  it('counts reaches with an explicit frames time base', () => {
    const { tick } = harness({ timeBase: 'frames' })
    expect([tick(), tick(), tick(), tick()]).toEqual(['false', 'false', 'false', 'true'])
  })

  it.each([250, 150])(
    'opens once per %d ms period at the same rate at 10, 30 and 60 fps',
    (periodMs) => {
      const durationMs = 6000
      const opens = [10, 30, 60].map((fps) => opensAt(fps, durationMs, msGate(periodMs)))
      expect(opens).toEqual([1, 1, 1].map(() => durationMs / periodMs))
    },
  )

  it('opens one period after its first reach in ms mode', () => {
    const { tick } = harness(msGate(200))
    const fired = [0, 100, 199, 200, 300, 399, 400].map((t) => {
      mockNowMs = t
      return tick()
    })
    expect(fired).toEqual(['false', 'false', 'false', 'true', 'false', 'false', 'true'])
  })

  it('opens on every reach when frames arrive slower than the period', () => {
    expect(opensAt(10, 1000, msGate(40))).toBe(10)
  })

  it('reads a period below 1 ms or an infinite one as 1 ms', () => {
    expect(opensAt(30, 1000, msGate(0))).toBe(30)
    expect(opensAt(30, 1000, msGate(Number.POSITIVE_INFINITY))).toBe(30)
  })

  it('restarts the period when the cue store is cleared', () => {
    const { tick, cueStore } = harness(msGate(200))
    mockNowMs = 1000
    tick()
    mockNowMs = 1150
    tick()
    cueStore.clear()
    const fired = [1160, 1300, 1360].map((t) => {
      mockNowMs = t
      return tick()
    })
    expect(fired).toEqual(['false', 'false', 'true'])
  })

  it('writes an open span of half the period by default', () => {
    const { tick, cueStore } = harness(msGate(200, { assignOpenMs: 'open_ms' }))
    tick()
    expect(cueStore.get('open_ms')).toEqual({ type: 'number', value: 100 })
  })

  it('sizes the open span from the period by its open fraction', () => {
    const { tick, cueStore } = harness(
      msGate(250, { assignOpenMs: 'open_ms', openFraction: { source: 'literal', value: 0.4 } }),
    )
    tick()
    expect(cueStore.get('open_ms')).toEqual({ type: 'number', value: 100 })
  })

  it('holds the open fraction to 0 through 1', () => {
    const over = (fraction: number) =>
      msGate(200, { assignOpenMs: 'open_ms', openFraction: { source: 'literal', value: fraction } })
    const spans = [-1, 3].map((fraction) => {
      const { tick, cueStore } = harness(over(fraction))
      tick()
      return cueStore.get('open_ms')?.value
    })
    expect(spans).toEqual([0, 200])
  })

  it('fires the true port every Nth evaluation and false otherwise', () => {
    const { tick } = harness()
    // divisor 4: frames 1,2,3 -> false, frame 4 -> true, 5,6,7 -> false, 8 -> true ...
    expect([tick(), tick(), tick(), tick()]).toEqual(['false', 'false', 'false', 'true'])
    expect([tick(), tick(), tick(), tick()]).toEqual(['false', 'false', 'false', 'true'])
  })

  it('keeps its counter in an internal cue-store key (no authored variable)', () => {
    const { tick, cueStore } = harness()
    tick()
    tick()
    expect(cueStore.get('__framegate_fg')?.value).toBe(2)
  })

  it('restarts the phase when the cue-store is cleared (activation reset)', () => {
    const { tick, cueStore } = harness()
    tick()
    tick()
    tick() // count 3
    cueStore.clear() // resetCueLevelVariables clears the store on activation
    // Phase restarts: three falses then a true again, not off-by-the-stale-count.
    expect([tick(), tick(), tick(), tick()]).toEqual(['false', 'false', 'false', 'true'])
  })

  it('falls back to divisor 1 (fires every frame) when the divisor resolves to NaN', () => {
    const cueStore = new Map<string, VariableValue>()
    cueStore.set('bad', { type: 'number', value: NaN })
    const context = {
      cueLevelVarStore: cueStore,
      groupLevelVarStore: new Map(),
      cueData: {},
    } as unknown as ExecutionContext
    const evalCtx: LogicNodeEvaluatorContext = {
      cueId: 'g:c',
      mode: 'yarg',
      lightManager: {} as never,
      cueLevelVarStore: cueStore,
      groupLevelVarStore: new Map(),
      variableDefinitions: [{ name: 'bad', type: 'number', scope: 'cue', initialValue: 0 }],
      executeNode: () => {},
    }
    const edges: Connection[] = [
      { from: 'fg', to: 'fired', fromPort: 'true' },
      { from: 'fg', to: 'idle', fromPort: 'false' },
    ]
    const node: FrameGateLogicNode = {
      id: 'fg',
      type: 'logic',
      logicType: 'frame-gate',
      divisor: { source: 'variable', name: 'bad' },
    }
    // Without the finite guard, count % NaN is never 0 and the gate sticks on false; it must fire instead.
    const fired = evaluateLogicNode(node, node.id, edges, context, evalCtx).includes('fired')
    expect(fired).toBe(true)
  })
})
