import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { EffectExecutionEngine } from '../../../../cues/node/runtime/EffectExecutionEngine'
import { EffectCompiler } from '../../../../cues/node/compiler/EffectCompiler'
import { UnknownValueWarnings } from '../../../../cues/node/runtime/valueResolver'
import type { YargEffectDefinition } from '../../../../cues/types/nodeCueTypes'
import { defaultCueData } from '../../../../cues/types/cueTypes'
import { noopRuntimeBroadcaster } from '../../../../runtime/broadcaster'
import { RENDERER_RECEIVE } from '../../../../../shared/ipcChannels'
import { createSequencerHarness, type SequencerHarness } from '../../../helpers/sequencerHarness'

/** An effect as a hand-edited file could hold it, parsed the way the loader reads one. */
const effectWithLogicType = (logicType: string): YargEffectDefinition =>
  JSON.parse(
    JSON.stringify({
      id: 'fx',
      name: 'Effect',
      mode: 'yarg',
      connections: [
        { from: 'L', to: 'N' },
        { from: 'N', to: 'A' },
      ],
      nodes: {
        events: [],
        actions: [
          {
            id: 'A',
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
              duration: { source: 'literal', value: 0 },
              waitUntilCondition: { source: 'literal', value: 'none' },
              waitUntilTime: { source: 'literal', value: 0 },
            },
            layer: { source: 'literal', value: 1 },
          },
        ],
        logic: [{ id: 'N', type: 'logic', logicType }],
        effectListeners: [{ id: 'L', type: 'effect-listener' }],
      },
    }),
  )

describe('a logic node whose type has no handler', () => {
  let h: SequencerHarness | null = null
  let engine: EffectExecutionEngine | null = null

  afterEach(() => {
    engine?.cancelAll()
    engine = null
    h?.cleanup()
    h = null
  })

  it.each(['constructor', 'toString', 'hasOwnProperty', 'no-such-node'])(
    "carries on past a '%s' node without wedging the effect",
    (logicType) => {
      const harness = createSequencerHarness({ frontCount: 1, backCount: 0 })
      h = harness
      const submit = jest.spyOn(harness.sequencer, 'addEffect')
      const runtimeErrors: unknown[] = []
      engine = new EffectExecutionEngine(
        EffectCompiler.compile(effectWithLogicType(logicType)),
        harness.sequencer,
        harness.lightManager,
        noopRuntimeBroadcaster(),
        new Map(),
        { ...defaultCueData },
        {
          callerMode: 'yarg',
          unknownValues: new UnknownValueWarnings('fx', true),
          runtimeCallbacks: {
            emit: (channel, payload) => {
              if (channel === RENDERER_RECEIVE.NODE_CUE_RUNTIME_ERROR) runtimeErrors.push(payload)
            },
          },
        },
      )
      engine.triggerEffect({ ...defaultCueData })
      expect(runtimeErrors).toEqual([])
      expect(submit).toHaveBeenCalledTimes(1)
      expect(engine.isBusy()).toBe(false)
    },
  )
})
