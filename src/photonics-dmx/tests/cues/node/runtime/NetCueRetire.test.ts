import { describe, expect, it } from '@jest/globals'
import { NodeCueCompiler } from '../../../../cues/node/compiler/NodeCueCompiler'
import { LightingNodeCue } from '../../../../cues/node/runtime/LightingNodeCue'
import { CueType, defaultCueData, type CueData } from '../../../../cues/types/cueTypes'
import type {
  ActionNode,
  NetEventNode,
  NetNodeCueDefinition,
  ValueSource,
} from '../../../../cues/types/nodeCueTypes'
import { DmxLightManager } from '../../../../controllers/DmxLightManager'
import { createMockLightingConfig } from '../../../helpers/testFixtures'
import { fakeLightingController } from '../../../helpers/fakeLightingController'

const lit = (value: string | number): ValueSource => ({ source: 'literal', value })

const white: ActionNode = {
  id: 'white',
  type: 'action',
  effectType: 'set-color',
  target: { groups: lit('front'), filter: lit('all') },
  color: { name: lit('white'), brightness: lit('max'), blendMode: lit('replace') },
  timing: {
    waitForCondition: lit('none'),
    waitForTime: lit(0),
    duration: lit(0),
    waitUntilCondition: lit('delay'),
    waitUntilTime: lit(400),
  },
  layer: lit(254),
}

/** A strobe drawing white on its start. */
function strobeCue(): LightingNodeCue {
  const started: NetEventNode = { id: 'started', type: 'event', eventType: 'cue-started' }
  const definition: NetNodeCueDefinition = {
    id: 'authored-strobe',
    name: 'Authored strobe',
    kind: 'lighting',
    cueType: CueType.Strobe_Fast,
    style: 'secondary',
    nodes: { events: [started], actions: [white] },
    connections: [{ from: started.id, to: white.id }],
    layout: { nodePositions: {} },
  }
  return new LightingNodeCue('g', NodeCueCompiler.compileCue(definition, 'yarg'))
}

const frame: CueData = { ...defaultCueData, currentScene: 'Gameplay', trackMode: 'tracked' }

describe('a retired net cue', () => {
  const lightManager = new DmxLightManager(createMockLightingConfig())

  it('leaves its effects showing until the next stop takes them off', () => {
    const sequencer = fakeLightingController()
    const cue = strobeCue()
    cue.execute(frame, sequencer, lightManager)

    cue.retire(sequencer)
    expect(sequencer.removeEffect).not.toHaveBeenCalled()
    cue.onStop(sequencer)

    expect(sequencer.removeEffect).toHaveBeenCalled()
  })

  it("retires and stops one rig's run alone when given that rig's sequencer", () => {
    const rigA = fakeLightingController()
    const rigB = fakeLightingController()
    const cue = strobeCue()
    cue.execute(frame, rigA, lightManager)
    cue.execute(frame, rigB, lightManager)

    cue.retire(rigA)
    cue.onStop(rigA)

    expect(rigA.removeEffect).toHaveBeenCalled()
    expect(rigB.removeEffect).not.toHaveBeenCalled()
  })
})
