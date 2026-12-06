import { describe, expect, it } from '@jest/globals'
import { NodeCueCompiler } from '../../../../cues/node/compiler/NodeCueCompiler'
import { AudioNodeCue } from '../../../../cues/node/runtime/AudioNodeCue'
import type {
  ActionNode,
  AudioEventNodeUnion,
  AudioLightingNodeCueDefinition,
  ValueSource,
} from '../../../../cues/types/nodeCueTypes'
import type { AudioCueData } from '../../../../cues/types/audioCueTypes'
import { DEFAULT_AUDIO_CONFIG } from '../../../../listeners/Audio/AudioConfig'
import { DmxLightManager } from '../../../../controllers/DmxLightManager'
import { createMockLightingConfig } from '../../../helpers/testFixtures'
import { fakeLightingController } from '../../../helpers/fakeLightingController'

const lit = (value: string | number): ValueSource => ({ source: 'literal', value })

const timing = {
  waitForCondition: lit('none'),
  waitForTime: lit(0),
  duration: lit(400),
  waitUntilCondition: lit('none'),
  waitUntilTime: lit(0),
}

const motionPattern: ActionNode = {
  id: 'circle',
  type: 'action',
  effectType: 'motion-pattern',
  target: { groups: lit('front'), filter: lit('all') },
  motionPattern: { pattern: lit('circle'), speed: lit(0.5), size: lit(30) },
  timing,
  layer: lit(120),
}

const setColour: ActionNode = {
  id: 'white',
  type: 'action',
  effectType: 'set-color',
  target: { groups: lit('front'), filter: lit('all') },
  color: { name: lit('white'), brightness: lit('max'), blendMode: lit('replace') },
  timing,
  layer: lit(200),
}

/** A strobe-style audio cue running `action` on every call. */
const strobeCue = (action: ActionNode): AudioNodeCue => {
  const definition: AudioLightingNodeCueDefinition = {
    kind: 'lighting',
    id: 'authored-strobe',
    cueTypeId: 'authored-strobe',
    name: 'Authored strobe',
    style: 'strobe',
    nodes: {
      events: [{ id: 'called', type: 'event', eventType: 'cue-called', triggerMode: 'edge' }],
      actions: [action],
    },
    connections: [{ from: 'called', to: action.id }],
  }
  return new AudioNodeCue('g', NodeCueCompiler.compileCue<AudioEventNodeUnion>(definition, 'audio'))
}

const frame = (): AudioCueData => ({
  timestamp: 0,
  executionCount: 1,
  audioData: { timestamp: 0, overallLevel: 0.5, bpm: 120, beatDetected: false, energy: 0.5 },
  config: DEFAULT_AUDIO_CONFIG,
  enabledBandCount: 0,
})

describe('a retired audio cue', () => {
  const lightManager = new DmxLightManager(createMockLightingConfig())

  it('leaves its motion pattern running until the next stop takes it off', async () => {
    const sequencer = fakeLightingController()
    const cue = strobeCue(motionPattern)
    await cue.execute(frame(), sequencer, lightManager)
    const started = sequencer.addMotionPattern.mock.calls.map(([name]) => name)

    cue.retire(sequencer)
    expect(sequencer.removeMotionPattern).not.toHaveBeenCalled()
    cue.onStop(sequencer)

    expect(started).toHaveLength(1)
    expect(sequencer.removeMotionPattern.mock.calls.map(([name]) => name)).toEqual(started)
  })

  it('leaves its effects showing until the next stop takes them off', async () => {
    const sequencer = fakeLightingController()
    const cue = strobeCue(setColour)
    await cue.execute(frame(), sequencer, lightManager)

    cue.retire(sequencer)
    expect(sequencer.removeEffect).not.toHaveBeenCalled()
    cue.onStop(sequencer)

    expect(sequencer.removeEffect).toHaveBeenCalled()
  })

  it("retires and stops one rig's run alone when given that rig's sequencer", async () => {
    const rigA = fakeLightingController()
    const rigB = fakeLightingController()
    const cue = strobeCue(motionPattern)
    await cue.execute(frame(), rigA, lightManager)
    await cue.execute(frame(), rigB, lightManager)

    cue.retire(rigA)
    cue.onStop(rigA)

    expect(rigA.removeMotionPattern).toHaveBeenCalled()
    expect(rigB.removeMotionPattern).not.toHaveBeenCalled()
  })
})
