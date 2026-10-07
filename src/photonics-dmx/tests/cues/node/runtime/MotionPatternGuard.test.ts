import { describe, expect, it, jest } from '@jest/globals'
import { NodeCueCompiler } from '../../../../cues/node/compiler/NodeCueCompiler'
import { MotionNodeCue } from '../../../../cues/node/runtime/MotionNodeCue'
import type {
  NetMotionNodeCueDefinition,
  NodeMotionPatternSetting,
} from '../../../../cues/types/nodeCueTypes'
import { DmxLightManager } from '../../../../controllers/DmxLightManager'
import { createMockLightingConfig } from '../../../helpers/testFixtures'
import { fakeLightingController } from '../../../helpers/fakeLightingController'
import type { CueData } from '../../../../cues/types/cueTypes'

type PatternField = Exclude<keyof NodeMotionPatternSetting, 'pattern'>

/** A motion cue running a custom pattern whose `field` reads the string variable `value`. */
function motionCue(field: PatternField, value: string): NetMotionNodeCueDefinition {
  return {
    kind: 'motion',
    id: 'motion-guard',
    name: 'Motion guard',
    variables: [{ name: 'value', type: 'string', scope: 'cue', initialValue: value }],
    nodes: {
      events: [{ id: 'called', type: 'event', eventType: 'cue-called' }],
      actions: [
        {
          id: 'pattern',
          type: 'action',
          effectType: 'motion-pattern',
          target: {
            groups: { source: 'literal', value: 'front' },
            filter: { source: 'literal', value: 'all' },
          },
          motionPattern: {
            pattern: { source: 'literal', value: 'custom' },
            speed: { source: 'literal', value: 0.5 },
            size: { source: 'literal', value: 30 },
            [field]: { source: 'variable', name: 'value' },
          },
          timing: {
            waitForCondition: { source: 'literal', value: 'none' },
            waitForTime: { source: 'literal', value: 0 },
            duration: { source: 'literal', value: 0 },
            waitUntilCondition: { source: 'literal', value: 'none' },
            waitUntilTime: { source: 'literal', value: 0 },
          },
          layer: { source: 'literal', value: 120 },
        },
      ],
    },
    connections: [{ from: 'called', to: 'pattern' }],
    layout: { nodePositions: {} },
  }
}

const frame = { beat: 'Off', strobeState: 'Strobe_Off', venueSize: 'Small' } as CueData

describe('a motion pattern field that resolves to a non-finite number', () => {
  it.each<PatternField>([
    'speed',
    'size',
    'fanSpread',
    'panAmplitude',
    'tiltAmplitude',
    'panPhaseOffset',
  ])('skips the pattern when %s reads Infinity', (field) => {
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    const sequencer = fakeLightingController()
    const cue = new MotionNodeCue(
      'g',
      NodeCueCompiler.compileCue(motionCue(field, 'Infinity'), 'yarg'),
    )

    cue.execute(frame, sequencer, new DmxLightManager(createMockLightingConfig()))

    expect(sequencer.addMotionPattern).not.toHaveBeenCalled()
    jest.restoreAllMocks()
  })

  it('runs the pattern when the field reads a finite number', () => {
    const sequencer = fakeLightingController()
    const cue = new MotionNodeCue(
      'g',
      NodeCueCompiler.compileCue(motionCue('fanSpread', '90'), 'yarg'),
    )

    cue.execute(frame, sequencer, new DmxLightManager(createMockLightingConfig()))

    expect(sequencer.addMotionPattern).toHaveBeenCalledTimes(1)
  })
})
