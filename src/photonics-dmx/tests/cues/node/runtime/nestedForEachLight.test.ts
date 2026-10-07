import { describe, expect, it } from '@jest/globals'
import { NodeCueCompiler } from '../../../../cues/node/compiler/NodeCueCompiler'
import { LightingNodeCue } from '../../../../cues/node/runtime/LightingNodeCue'
import { DmxLightManager } from '../../../../controllers/DmxLightManager'
import { CueType, defaultCueData } from '../../../../cues/types/cueTypes'
import type { ActionNode, NetNodeCueDefinition } from '../../../../cues/types/nodeCueTypes'
import { createMockLightingConfig, rgbLight } from '../../../helpers/testFixtures'
import { fakeLightingController } from '../../../helpers/fakeLightingController'

const paintOuter: ActionNode = {
  id: 'paintOuter',
  type: 'action',
  effectType: 'set-color',
  target: {
    groups: { source: 'variable', name: 'outerLight' },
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
    waitUntilCondition: { source: 'literal', value: 'none' },
    waitUntilTime: { source: 'literal', value: 0 },
  },
  layer: { source: 'literal', value: 5 },
}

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
})
