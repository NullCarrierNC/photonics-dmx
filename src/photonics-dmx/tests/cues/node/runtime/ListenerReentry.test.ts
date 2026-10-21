import { afterEach, describe, expect, it } from '@jest/globals'
import { NodeExecutionEngine } from '../../../../cues/node/runtime/NodeExecutionEngine'
import { EffectExecutionEngine } from '../../../../cues/node/runtime/EffectExecutionEngine'
import { NodeCueCompiler } from '../../../../cues/node/compiler/NodeCueCompiler'
import { EffectCompiler } from '../../../../cues/node/compiler/EffectCompiler'
import { EffectRegistry } from '../../../../cues/node/runtime/EffectRegistry'
import { UnknownValueWarnings } from '../../../../cues/node/runtime/valueResolver'
import { validateYargNodeCueFile } from '../../../../cues/node/schema/validation'
import type {
  ActionNode,
  NetNodeCueDefinition,
  ValueSource,
  VariableDefinition,
  YargEffectDefinition,
} from '../../../../cues/types/nodeCueTypes'
import { CueType, defaultCueData, type CueData } from '../../../../cues/types/cueTypes'
import type { NodeRuntimeCallbacks } from '../../../../cues/node/runtime/executionTypes'
import { noopRuntimeBroadcaster } from '../../../../runtime/broadcaster'
import { RENDERER_RECEIVE } from '../../../../../shared/ipcChannels'
import { createSequencerHarness, type SequencerHarness } from '../../../helpers/sequencerHarness'

const lit = (value: string | number): ValueSource => ({ source: 'literal', value })

/** An action on the strobe group that holds its graph until `waitUntil` fires. */
const strobeStep = (waitUntil: ValueSource): ActionNode => ({
  id: 'A',
  type: 'action',
  effectType: 'set-color',
  target: { groups: lit('strobe'), filter: lit('all') },
  color: { name: lit('white'), brightness: lit('max') },
  layer: lit(1),
  timing: {
    waitForCondition: lit('none'),
    waitForTime: lit(0),
    duration: lit(50),
    waitUntilCondition: waitUntil,
    waitUntilTime: lit(100),
  },
})

/** A cue whose `step` listener runs the strobe action, then raises `step` again. */
const stepLoopCue = (waitUntil: ValueSource): NetNodeCueDefinition => ({
  id: 'step-loop',
  name: 'Step loop',
  kind: 'lighting',
  cueType: CueType.Default,
  style: 'primary',
  events: [{ name: 'step' }],
  variables: [{ name: 'wait', type: 'string', scope: 'cue', initialValue: 'none' }],
  nodes: {
    events: [{ id: 'E', type: 'event', eventType: 'cue-started' }],
    actions: [strobeStep(waitUntil)],
    eventRaisers: [
      { id: 'R0', type: 'event-raiser', eventName: 'step' },
      { id: 'R1', type: 'event-raiser', eventName: 'step' },
    ],
    eventListeners: [{ id: 'L', type: 'event-listener', eventName: 'step' }],
  },
  connections: [
    { from: 'E', to: 'R0' },
    { from: 'L', to: 'A' },
    { from: 'A', to: 'R1' },
  ],
})

/** The same loop inside an effect, entered from its effect listener. */
const stepLoopEffect: YargEffectDefinition = {
  id: 'step-loop-effect',
  mode: 'yarg',
  name: 'Step loop',
  events: [{ name: 'step' }],
  nodes: {
    events: [],
    actions: [strobeStep(lit('beat'))],
    eventRaisers: [
      { id: 'R0', type: 'event-raiser', eventName: 'step' },
      { id: 'R1', type: 'event-raiser', eventName: 'step' },
    ],
    eventListeners: [{ id: 'L', type: 'event-listener', eventName: 'step' }],
    effectListeners: [{ id: 'entry', type: 'effect-listener' }],
  },
  connections: [
    { from: 'entry', to: 'R0' },
    { from: 'L', to: 'A' },
    { from: 'A', to: 'R1' },
  ],
}

const cueData = (): CueData => ({ ...defaultCueData, lightingCue: CueType.Default })

/** Counts what the engine sends to the renderer. */
function recorder() {
  const counts = { listenerRuns: 0, nodeMessages: 0 }
  const runtimeErrors: unknown[] = []
  const callbacks: NodeRuntimeCallbacks = {
    emit: (channel, payload) => {
      if (channel === RENDERER_RECEIVE.NODE_CUE_RUNTIME_ERROR) runtimeErrors.push(payload)
      if (channel !== RENDERER_RECEIVE.NODE_EXECUTION) return
      counts.nodeMessages++
      const { type, nodeId } = payload as { type: string; nodeId: string }
      if (type === 'activated' && nodeId === 'L') counts.listenerRuns++
    },
  }
  return { counts, runtimeErrors, callbacks }
}

describe('an event raised again while its own listeners run', () => {
  let h: SequencerHarness | null = null
  let stop: (() => void) | null = null

  afterEach(() => {
    stop?.()
    stop = null
    h?.cleanup()
    h = null
  })

  function startCue(waitUntil: ValueSource, strobeCount: number) {
    const harness = createSequencerHarness({ frontCount: 1, backCount: 0, strobeCount })
    h = harness
    const definition = stepLoopCue(waitUntil)
    const compiled = NodeCueCompiler.compileCue(definition, 'yarg')
    const variables: VariableDefinition[] = definition.variables ?? []
    const cueVars = new Map([['wait', { type: 'string' as const, value: 'none' }]])
    const record = recorder()
    const engine = new NodeExecutionEngine(
      compiled,
      'test:step-loop',
      harness.sequencer,
      harness.lightManager,
      noopRuntimeBroadcaster(),
      cueVars,
      new Map(),
      new EffectRegistry(),
      variables,
      {
        runtimeCallbacks: record.callbacks,
        unknownValues: new UnknownValueWarnings('test:step-loop', true),
      },
    )
    stop = () => engine.cancelAll()
    engine.startExecution(compiled.eventMap.get('E')!, cueData())
    return { ...record, engine, harness }
  }

  it('accepts a loop that waits on its action', () => {
    const file = { version: 1, mode: 'yarg', group: { id: 'g', name: 'G' } }
    const result = validateYargNodeCueFile({ ...file, cues: [stepLoopCue(lit('beat'))] })
    expect(result.errors).toEqual([])
  })

  it('stops the loop when the action finds no lights on this rig', () => {
    const run = startCue(lit('beat'), 0)
    expect(run.runtimeErrors).toEqual([])
    expect(run.counts.listenerRuns).toBe(1)
    expect(run.counts.nodeMessages).toBeLessThan(20)
    expect(run.engine.getExecutionState().activeContexts).toEqual([])
  })

  it('stops the loop when a variable wait resolves to none', () => {
    const run = startCue({ source: 'variable', name: 'wait' }, 1)
    expect(run.runtimeErrors).toEqual([])
    expect(run.counts.listenerRuns).toBe(1)
    expect(run.engine.getExecutionState().activeContexts).toEqual([])
  })

  it('raises the event again once the action has waited', () => {
    const run = startCue(lit('delay'), 1)
    expect(run.counts.listenerRuns).toBe(1)
    for (let i = 0; i < 40; i++) run.harness.advanceBy(10)
    expect(run.runtimeErrors).toEqual([])
    expect(run.counts.listenerRuns).toBeGreaterThan(1)
  })

  it('stops the same loop inside an effect', () => {
    const harness = createSequencerHarness({ frontCount: 1, backCount: 0, strobeCount: 0 })
    h = harness
    const record = recorder()
    const engine = new EffectExecutionEngine(
      EffectCompiler.compile(stepLoopEffect),
      harness.sequencer,
      harness.lightManager,
      noopRuntimeBroadcaster(),
      new Map(),
      cueData(),
      {
        callerMode: 'yarg',
        unknownValues: new UnknownValueWarnings('step-loop', true),
        runtimeCallbacks: record.callbacks,
      },
    )
    stop = () => engine.cancelAll()
    engine.triggerEffect(cueData())
    expect(record.runtimeErrors).toEqual([])
    expect(record.counts.listenerRuns).toBe(1)
    expect(engine.isBusy()).toBe(false)
  })
})
