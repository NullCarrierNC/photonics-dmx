import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { NodeExecutionEngine } from '../../../../cues/node/runtime/NodeExecutionEngine'
import { NodeCueCompiler } from '../../../../cues/node/compiler/NodeCueCompiler'
import { EffectCompiler } from '../../../../cues/node/compiler/EffectCompiler'
import { EffectRegistry } from '../../../../cues/node/runtime/EffectRegistry'
import type {
  NetNodeCueDefinition,
  ValueSource,
  YargEffectDefinition,
} from '../../../../cues/types/nodeCueTypes'
import { CueType, defaultCueData, type CueData } from '../../../../cues/types/cueTypes'
import type { Effect } from '../../../../types'
import { noopRuntimeBroadcaster } from '../../../../runtime/broadcaster'
import { createSequencerHarness, type SequencerHarness } from '../../../helpers/sequencerHarness'

const lit = (value: string | number): ValueSource => ({ source: 'literal', value })

/** An effect painting the front on the layer its one number parameter gives, 7 by default. */
const layerEffect = (parameter: string): YargEffectDefinition => ({
  id: 'fx',
  name: 'Layer effect',
  mode: 'yarg',
  variables: [
    { name: parameter, type: 'number', scope: 'cue', initialValue: 7, isParameter: true },
  ],
  connections: [{ from: 'L', to: 'A' }],
  nodes: {
    events: [],
    actions: [
      {
        id: 'A',
        type: 'action',
        effectType: 'set-color',
        target: { groups: lit('front'), filter: lit('all') },
        color: { name: lit('red'), brightness: lit('high') },
        timing: {
          waitForCondition: lit('none'),
          waitForTime: lit(0),
          duration: lit(0),
          waitUntilCondition: lit('none'),
          waitUntilTime: lit(0),
        },
        layer: { source: 'variable', name: parameter },
      },
    ],
    effectListeners: [{ id: 'L', type: 'effect-listener' }],
  },
})

const raisingCue = (parameterValues: Record<string, ValueSource>): NetNodeCueDefinition => ({
  id: 'raiser-cue',
  name: 'Raiser cue',
  kind: 'lighting',
  cueType: CueType.Default,
  style: 'primary',
  nodes: {
    events: [{ id: 'E', type: 'event', eventType: 'cue-started' }],
    actions: [],
    effectRaisers: [{ id: 'R', type: 'effect-raiser', effectId: 'fx', parameterValues }],
  },
  connections: [{ from: 'E', to: 'R' }],
})

const cueData = (): CueData => ({ ...defaultCueData, lightingCue: CueType.Default })

describe('effect parameters named like members every object has', () => {
  let h: SequencerHarness | null = null
  let engine: NodeExecutionEngine | null = null

  afterEach(() => {
    engine?.cancelAll()
    engine = null
    h?.cleanup()
    h = null
  })

  function layerPlayed(parameter: string, parameterValues: Record<string, ValueSource>): number {
    const harness = createSequencerHarness({ frontCount: 1, backCount: 0 })
    h = harness
    const effects = new EffectRegistry()
    effects.registerEffect('fx', EffectCompiler.compile(layerEffect(parameter)))
    const submit = jest.spyOn(harness.sequencer, 'addEffect')
    const compiled = NodeCueCompiler.compileCue(raisingCue(parameterValues), 'yarg')
    engine = new NodeExecutionEngine(
      compiled,
      'test:raiser-cue',
      harness.sequencer,
      harness.lightManager,
      noopRuntimeBroadcaster(),
      new Map(),
      new Map(),
      effects,
      [],
    )
    engine.startExecution(compiled.eventMap.get('E')!, cueData())
    const effect: Effect = submit.mock.calls[0][1]
    return effect.transitions[0].layer
  }

  it.each(['stepLayer', 'valueOf', 'toString', 'constructor', 'hasOwnProperty'])(
    "plays the initial value of '%s' when the raiser leaves it unset",
    (parameter) => {
      expect(layerPlayed(parameter, {})).toBe(7)
    },
  )

  it.each(['stepLayer', 'valueOf', 'constructor'])(
    "plays the value the raiser passes for '%s'",
    (parameter) => {
      expect(layerPlayed(parameter, { [parameter]: lit(3) })).toBe(3)
    },
  )
})
