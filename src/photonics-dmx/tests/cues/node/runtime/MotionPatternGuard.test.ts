import { describe, expect, it, jest } from '@jest/globals'
import { NodeCueCompiler } from '../../../../cues/node/compiler/NodeCueCompiler'
import { MotionNodeCue } from '../../../../cues/node/runtime/MotionNodeCue'
import type {
  NetMotionNodeCueDefinition,
  NodeMotionPatternSetting,
  NodePositionSetting,
} from '../../../../cues/types/nodeCueTypes'
import { DmxLightManager } from '../../../../controllers/DmxLightManager'
import { createMockLightingConfig } from '../../../helpers/testFixtures'
import { fakeLightingController } from '../../../helpers/fakeLightingController'
import type { CueData } from '../../../../cues/types/cueTypes'
import { createSequencerHarness } from '../../../helpers/sequencerHarness'
import { MAX_MOTION_PATTERN_SPEED_HZ } from '../../../../constants/nodeConstants'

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

/** A motion cue that aims its lights at `position`, which may read the string variable `value`. */
function aimCue(id: string, position: NodePositionSetting, value = ''): NetMotionNodeCueDefinition {
  const pattern = motionCue('speed', value)
  const [action] = pattern.nodes.actions
  return {
    ...pattern,
    id,
    nodes: {
      ...pattern.nodes,
      actions: [{ ...action, effectType: 'set-position', motionPattern: undefined, position }],
    },
  }
}

const variable = { source: 'variable', name: 'value' } as const
const literal = (value: number) => ({ source: 'literal', value }) as const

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

describe('a set-position value that resolves to a non-finite number', () => {
  it.each<[string, NodePositionSetting]>([
    ['pan', { mode: 'absolute', pan: variable, tilt: literal(50) }],
    ['tilt', { mode: 'offset', pan: literal(10), tilt: variable }],
    ['bearing', { mode: 'direction', bearing: variable, angle: literal(20) }],
    ['angle', { mode: 'direction', bearing: literal(90), angle: variable }],
  ])('leaves the head where it was aimed when the %s reads Infinity', (_, position) => {
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    const harness = createSequencerHarness({ frontCount: 1, backCount: 0, movingHead: true })
    const aim = (cue: NetMotionNodeCueDefinition): void =>
      new MotionNodeCue('g', NodeCueCompiler.compileCue(cue, 'yarg')).execute(
        frame,
        harness.sequencer,
        harness.lightManager,
      )
    try {
      aim(aimCue('aim-first', { mode: 'absolute', pan: literal(30), tilt: literal(40) }))
      harness.advanceBy(10)
      harness.advanceBy(10)
      aim(aimCue('aim-next', position, 'Infinity'))
      harness.advanceBy(10)
      harness.advanceBy(10)

      const head = harness.getLightState(harness.frontLightIds[0])
      expect(head?.pan).toBeCloseTo(30)
      expect(head?.tilt).toBeCloseTo(40)
    } finally {
      harness.cleanup()
      jest.restoreAllMocks()
    }
  })
})

describe('a motion pattern speed above the ceiling', () => {
  it.each(['yarg', 'rb3'] as const)('sweeps the head no faster than it on the %s path', (mode) => {
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    const harness = createSequencerHarness({ frontCount: 1, backCount: 0, movingHead: true })
    try {
      new MotionNodeCue('g', NodeCueCompiler.compileCue(motionCue('speed', '20'), mode)).execute(
        frame,
        harness.sequencer,
        harness.lightManager,
      )
      const seconds = 2
      const pans: number[] = []
      for (let elapsed = 0; elapsed < seconds * 1000; elapsed += 10) {
        harness.advanceBy(10)
        pans.push(harness.getLightState(harness.frontLightIds[0])?.pan ?? 0)
      }
      const steps = pans
        .slice(1)
        .map((pan, i) => Math.sign(pan - pans[i]))
        .filter(Boolean)
      const reversals = steps.slice(1).filter((step, i) => step !== steps[i]).length

      expect(reversals).toBeGreaterThan(0)
      expect(reversals).toBeLessThanOrEqual(2 * MAX_MOTION_PATTERN_SPEED_HZ * seconds + 1)
    } finally {
      harness.cleanup()
      jest.restoreAllMocks()
    }
  })
})
