import { describe, expect, it } from '@jest/globals'
import { NodeCueCompiler } from '../../../../cues/node/compiler/NodeCueCompiler'
import { EffectCompiler } from '../../../../cues/node/compiler/EffectCompiler'
import { EffectRegistry } from '../../../../cues/node/runtime/EffectRegistry'
import { LightingNodeCue } from '../../../../cues/node/runtime/LightingNodeCue'
import { DmxLightManager } from '../../../../controllers/DmxLightManager'
import { CueType, defaultCueData } from '../../../../cues/types/cueTypes'
import type {
  ActionNode,
  NetNodeCueDefinition,
  YargEffectDefinition,
} from '../../../../cues/types/nodeCueTypes'
import { createMockLightingConfig, rgbLight } from '../../../helpers/testFixtures'
import { fakeLightingController } from '../../../helpers/fakeLightingController'
import { createSequencerHarness } from '../../../helpers/sequencerHarness'

/** A red paint of the lights `variable` holds, which waits for `until` once it is lit. */
const paint = (id: string, variable: string, until: 'none' | 'beat' = 'none'): ActionNode => ({
  id,
  type: 'action',
  effectType: 'set-color',
  target: {
    groups: { source: 'variable', name: variable },
    filter: { source: 'literal', value: 'all' },
  },
  color: {
    name: { source: 'literal', value: 'red' },
    brightness: { source: 'literal', value: 'max' },
  },
  timing: {
    waitForCondition: { source: 'literal', value: 'none' },
    waitForTime: { source: 'literal', value: 0 },
    duration: { source: 'literal', value: 0 },
    waitUntilCondition: { source: 'literal', value: until },
    waitUntilTime: { source: 'literal', value: 0 },
  },
  layer: { source: 'literal', value: 5 },
})

const paintOuter = paint('paintOuter', 'outerLight')

/** An outer loop over the front lights whose body runs an inner loop, then paints its light. */
const nestedLoops: NetNodeCueDefinition = {
  kind: 'lighting',
  id: 'nested',
  name: 'Nested',
  cueType: CueType.Chorus,
  style: 'secondary',
  variables: [
    { name: 'all', type: 'light-array', scope: 'cue', initialValue: [] },
    { name: 'outerLight', type: 'light-array', scope: 'cue', initialValue: [] },
    { name: 'outerIdx', type: 'number', scope: 'cue', initialValue: 0 },
    { name: 'innerLight', type: 'light-array', scope: 'cue', initialValue: [] },
    { name: 'innerIdx', type: 'number', scope: 'cue', initialValue: 0 },
  ],
  nodes: {
    events: [{ id: 'called', type: 'event', eventType: 'cue-called' }],
    logic: [
      {
        id: 'getAll',
        type: 'logic',
        logicType: 'config-data',
        dataProperty: 'front-lights-array',
        assignTo: 'all',
      },
      {
        id: 'outer',
        type: 'logic',
        logicType: 'for-each-light',
        sourceVariable: 'all',
        currentLightVariable: 'outerLight',
        currentIndexVariable: 'outerIdx',
      },
      {
        id: 'inner',
        type: 'logic',
        logicType: 'for-each-light',
        sourceVariable: 'all',
        currentLightVariable: 'innerLight',
        currentIndexVariable: 'innerIdx',
      },
    ],
    actions: [paintOuter],
  },
  connections: [
    { from: 'called', to: 'getAll' },
    { from: 'getAll', to: 'outer' },
    { from: 'outer', to: 'inner', fromPort: 'each' },
    { from: 'inner', to: 'paintOuter', fromPort: 'done' },
  ],
}

describe('nested for-each-light', () => {
  it('gives an action after the inner loop its own effect name on each outer light', () => {
    const frontLights = [1, 2, 3, 4].map((position) =>
      rgbLight({ id: `front-${position}`, fixtureId: `fixture-${position}`, position }),
    )
    const lightManager = new DmxLightManager(createMockLightingConfig({ frontLights }))
    const sequencer = fakeLightingController()
    const cue = new LightingNodeCue('g1', NodeCueCompiler.compileCue(nestedLoops, 'yarg'))

    cue.execute({ ...defaultCueData, beatsPerMinute: 120 }, sequencer, lightManager)

    const names = sequencer.addEffect.mock.calls.map(([name]) => name)
    expect(names).toHaveLength(4)
    expect(new Set(names).size).toBe(4)
  })

  /**
   * An outer loop over the front lights whose inner loop runs over the outer light alone, so each
   * outer pass runs the inner body `body` once, at inner index 0.
   */
  const innerBody = (
    body: Partial<Pick<NetNodeCueDefinition['nodes'], 'actions' | 'effectRaisers'>>,
    bodyId: string,
  ): NetNodeCueDefinition => ({
    ...nestedLoops,
    nodes: {
      ...nestedLoops.nodes,
      logic: nestedLoops.nodes.logic?.map((node) =>
        node.id === 'inner' && node.logicType === 'for-each-light'
          ? { ...node, sourceVariable: 'outerLight' }
          : node,
      ),
      actions: body.actions ?? [],
      effectRaisers: body.effectRaisers,
    },
    connections: [
      ...nestedLoops.connections.filter((connection) => connection.to !== 'paintOuter'),
      { from: 'inner', to: bodyId, fromPort: 'each' },
    ],
  })

  /** An effect that paints its `lights` parameter red and holds it until the next beat. */
  const holdLights: YargEffectDefinition = {
    id: 'hold-lights',
    name: 'Hold lights',
    mode: 'yarg',
    variables: [
      { name: 'lights', type: 'light-array', scope: 'cue', initialValue: [], isParameter: true },
    ],
    nodes: {
      events: [],
      actions: [paint('hold', 'lights', 'beat')],
      effectListeners: [{ id: 'entry', type: 'effect-listener' }],
    },
    connections: [{ from: 'entry', to: 'hold' }],
  }

  const litFrontLights = (definition: NetNodeCueDefinition, effects?: EffectRegistry) => {
    const h = createSequencerHarness({ frontCount: 2, backCount: 0 })
    const cue = new LightingNodeCue('g1', NodeCueCompiler.compileCue(definition, 'yarg'), effects)
    cue.execute({ ...defaultCueData, beatsPerMinute: 120 }, h.sequencer, h.lightManager)
    h.advanceBy(20)
    const lit = h.frontLightIds.filter((id) => (h.getLightState(id)?.intensity ?? 0) > 0)
    cue.onStopEveryRig()
    h.cleanup()
    return lit
  }

  it('gives an action in the inner body its own effect name on each outer light', () => {
    const definition = innerBody(
      { actions: [paint('holdInner', 'innerLight', 'beat')] },
      'holdInner',
    )

    expect(litFrontLights(definition)).toEqual(['front-1', 'front-2'])
  })

  it('raises an effect in the inner body on each outer light', () => {
    const effects = new EffectRegistry()
    effects.registerEffect(holdLights.id, EffectCompiler.compile(holdLights))
    const definition = innerBody(
      {
        effectRaisers: [
          {
            id: 'raiseInner',
            type: 'effect-raiser',
            effectId: holdLights.id,
            parameterValues: { lights: { source: 'variable', name: 'innerLight' } },
          },
        ],
      },
      'raiseInner',
    )

    expect(litFrontLights(definition, effects)).toEqual(['front-1', 'front-2'])
  })
})
