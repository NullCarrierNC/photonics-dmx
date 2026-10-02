import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { EffectExecutionEngine } from '../../../../cues/node/runtime/EffectExecutionEngine'
import { EffectCompiler } from '../../../../cues/node/compiler/EffectCompiler'
import { UnknownValueWarnings } from '../../../../cues/node/runtime/valueResolver'
import type {
  ActionNode,
  ValueSource,
  YargEffectDefinition,
} from '../../../../cues/types/nodeCueTypes'
import { CueType, defaultCueData, type CueData } from '../../../../cues/types/cueTypes'
import { noopRuntimeBroadcaster } from '../../../../runtime/broadcaster'
import { RENDERER_RECEIVE } from '../../../../../shared/ipcChannels'
import { createSequencerHarness, type SequencerHarness } from '../../../helpers/sequencerHarness'

const lit = (value: string | number): ValueSource => ({ source: 'literal', value })

const action = (id: string, group: string, waitUntil: string): ActionNode => ({
  id,
  type: 'action',
  effectType: 'set-color',
  target: { groups: lit(group), filter: lit('all') },
  color: { name: lit('red'), brightness: lit('high'), blendMode: lit('replace') },
  layer: lit(1),
  timing: {
    waitForCondition: lit('none'),
    waitForTime: lit(0),
    duration: lit(0),
    waitUntilCondition: lit(waitUntil),
    waitUntilTime: lit(0),
  },
})

const loopEffect = (first: ActionNode, second: ActionNode): YargEffectDefinition => ({
  id: 'loop-effect',
  mode: 'yarg',
  name: 'Loop',
  connections: [
    { from: 'entry', to: first.id },
    { from: first.id, to: second.id },
    { from: second.id, to: first.id },
  ],
  nodes: {
    events: [],
    actions: [first, second],
    effectListeners: [{ id: 'entry', type: 'effect-listener' }],
  },
})

const SUBMIT_METHODS = [
  'addEffect',
  'setEffect',
  'updateEffect',
  'addEffectUnblockedName',
  'setEffectUnblockedName',
  'addEffectUnblockedNameWithCallback',
  'setEffectUnblockedNameWithCallback',
] as const

const cueData = (): CueData => ({ ...defaultCueData, lightingCue: CueType.Default })

describe('an effect loop that runs without waiting', () => {
  let h: SequencerHarness | null = null
  let engine: EffectExecutionEngine | null = null

  afterEach(() => {
    engine?.cancelAll()
    engine = null
    h?.cleanup()
    h = null
  })

  function trigger(definition: YargEffectDefinition, strobeCount: number) {
    const harness = createSequencerHarness({ frontCount: 1, backCount: 0, strobeCount })
    h = harness
    const spies = SUBMIT_METHODS.map((method) => jest.spyOn(harness.sequencer, method))
    const runtimeErrors: unknown[] = []
    const run = new EffectExecutionEngine(
      EffectCompiler.compile(definition),
      harness.sequencer,
      harness.lightManager,
      noopRuntimeBroadcaster(),
      new Map(),
      cueData(),
      {
        callerMode: 'yarg',
        unknownValues: new UnknownValueWarnings('loop-test'),
        runtimeCallbacks: {
          emit: (channel, payload) => {
            if (channel === RENDERER_RECEIVE.NODE_CUE_RUNTIME_ERROR) runtimeErrors.push(payload)
          },
        },
      },
    )
    engine = run
    run.triggerEffect(cueData())
    const submitted = spies.flatMap((spy) => spy.mock.calls.map((call) => String(call[0])))
    return { busy: run.isBusy(), submitted, runtimeErrors }
  }

  it('runs each action of a loop with no waits once per trigger', () => {
    const run = trigger(loopEffect(action('A', 'front', 'none'), action('B', 'front', 'none')), 0)
    expect(run.runtimeErrors).toEqual([])
    expect(run.submitted).toEqual([expect.stringMatching(/_chain_A$/)])
    expect(run.busy).toBe(false)
  })

  it('stops a loop whose waiting action finds no lights on this rig', () => {
    const run = trigger(loopEffect(action('A', 'strobe', 'beat'), action('B', 'front', 'none')), 0)
    expect(run.runtimeErrors).toEqual([])
    expect(run.submitted).toEqual([expect.stringMatching(/_B$/)])
    expect(run.busy).toBe(false)
  })

  it('waits on the same loop on a rig that has the group', () => {
    const run = trigger(loopEffect(action('A', 'strobe', 'beat'), action('B', 'front', 'none')), 1)
    expect(run.runtimeErrors).toEqual([])
    expect(run.submitted).toEqual([expect.stringMatching(/_A$/)])
    expect(run.busy).toBe(true)
  })
})
