import { describe, expect, it } from '@jest/globals'
import { CueType } from '../../../../cues/types/cueTypes'
import {
  NodeCueCompiler,
  NodeCueCompilationError,
} from '../../../../cues/node/compiler/NodeCueCompiler'
import {
  EffectCompiler,
  EffectCompilationError,
} from '../../../../cues/node/compiler/EffectCompiler'
import type {
  ActionNode,
  NetLightingNodeCueDefinition,
  NodeColorSetting,
  YargEffectDefinition,
} from '../../../../cues/types/nodeCueTypes'
import { createDefaultActionTiming } from '../../../../cues/types/nodeCueTypes'

/**
 * Cross-compiler parity:
 *
 * Each test case builds the smallest valid YARG cue and YARG effect (one event/listener wired to
 * one action), substitutes the same invalid action payload, and asserts both
 * `NodeCueCompiler.compileYargCue` and `EffectCompiler.compileYargEffect` reject with errors that
 * carry their compiler-specific class but identical messages.
 */

function baseValidAction(): ActionNode {
  return {
    id: 'a1',
    type: 'action',
    effectType: 'set-color',
    target: {
      groups: { source: 'literal', value: 'front' },
      filter: { source: 'literal', value: 'all' },
    },
    color: baseColor(),
    timing: createDefaultActionTiming(),
  }
}

function baseColor(overrides: Partial<NodeColorSetting> = {}): NodeColorSetting {
  return {
    name: { source: 'literal', value: 'red' },
    brightness: { source: 'literal', value: 'high' },
    ...overrides,
  }
}

function buildCue(action: ActionNode): NetLightingNodeCueDefinition {
  return {
    id: 'cue-1',
    name: 'Test Cue',
    kind: 'lighting',
    cueType: CueType.BigRockEnding,
    style: 'primary',
    nodes: {
      events: [{ id: 'e1', type: 'event', eventType: 'beat' }],
      actions: [action],
    },
    connections: [{ from: 'e1', to: action.id }],
  } as NetLightingNodeCueDefinition
}

function buildEffect(action: ActionNode): YargEffectDefinition {
  return {
    id: 'effect-1',
    name: 'Test Effect',
    mode: 'yarg',
    nodes: {
      events: [],
      actions: [action],
      effectListeners: [{ id: 'l1', type: 'effect-listener' }],
    },
    connections: [{ from: 'l1', to: action.id }],
  } as YargEffectDefinition
}

interface ParityCase {
  description: string
  action: ActionNode
  expectedMessageMatch: RegExp
}

const PARITY_CASES: ParityCase[] = [
  {
    description: 'rejects a literal layer on the blackout layer',
    action: { ...baseValidAction(), layer: { source: 'literal', value: 255 } },
    expectedMessageMatch: /layer must be a number from 0 to 254/,
  },
  {
    description: 'rejects a negative literal layer',
    action: { ...baseValidAction(), layer: { source: 'literal', value: -1 } },
    expectedMessageMatch: /layer must be a number from 0 to 254/,
  },
  {
    description: 'rejects missing target.groups',
    action: {
      ...baseValidAction(),
      target: {
        groups: undefined as unknown as ActionNode['target']['groups'],
        filter: { source: 'literal', value: 'all' },
      },
    },
    expectedMessageMatch: /must target at least one group/,
  },
  {
    description: 'rejects empty literal groups',
    action: {
      ...baseValidAction(),
      target: {
        groups: { source: 'literal', value: '' },
        filter: { source: 'literal', value: 'all' },
      },
    },
    expectedMessageMatch: /must target at least one group/,
  },
  {
    description: 'rejects missing target.filter',
    action: {
      ...baseValidAction(),
      target: {
        groups: { source: 'literal', value: 'front' },
        filter: undefined as unknown as ActionNode['target']['filter'],
      },
    },
    expectedMessageMatch: /target\.filter is required/,
  },
  {
    description: 'rejects unknown literal LightTarget filter',
    action: {
      ...baseValidAction(),
      target: {
        groups: { source: 'literal', value: 'front' },
        filter: { source: 'literal', value: 'not-a-real-target' },
      },
    },
    expectedMessageMatch: /target\.filter 'not-a-real-target' is not a known LightTarget/,
  },
  {
    description: 'rejects an unknown literal group in a group list',
    action: {
      ...baseValidAction(),
      target: {
        groups: { source: 'literal', value: 'front, frnt' },
        filter: { source: 'literal', value: 'all' },
      },
    },
    expectedMessageMatch: /target\.groups 'frnt' is not a known LocationGroup/,
  },
  {
    description: 'rejects an unknown literal brightness',
    action: {
      ...baseValidAction(),
      color: baseColor({ brightness: { source: 'literal', value: 'bright' } }),
    },
    expectedMessageMatch: /color\.brightness 'bright' is not a known Brightness/,
  },
  {
    description: 'rejects set-color without color',
    action: { ...baseValidAction(), effectType: 'set-color', color: undefined },
    expectedMessageMatch: /set-color.*must include color/,
  },
  {
    description: 'rejects set-position without position',
    action: {
      ...baseValidAction(),
      effectType: 'set-position',
      color: undefined,
      position: undefined,
    } as ActionNode,
    expectedMessageMatch: /set-position.*must include position/,
  },
  {
    description: 'rejects motion-pattern without motionPattern',
    action: {
      ...baseValidAction(),
      effectType: 'motion-pattern',
      color: undefined,
      motionPattern: undefined,
    } as ActionNode,
    expectedMessageMatch: /motion-pattern.*must include motionPattern/,
  },
  {
    description: 'rejects an unknown literal waitForCondition',
    action: {
      ...baseValidAction(),
      timing: {
        ...createDefaultActionTiming(),
        waitForCondition: { source: 'literal', value: 'definitely-not-a-condition' },
      },
    },
    expectedMessageMatch:
      /waitForCondition 'definitely-not-a-condition' is not a known wait condition/,
  },
  {
    description: 'rejects a negative literal waitForTime',
    action: {
      ...baseValidAction(),
      timing: {
        ...createDefaultActionTiming(),
        waitForTime: { source: 'literal', value: -1 },
      },
    },
    expectedMessageMatch: /waitForTime must be a non-negative finite number/,
  },
  {
    description: 'rejects a non-finite literal duration',
    action: {
      ...baseValidAction(),
      timing: {
        ...createDefaultActionTiming(),
        duration: { source: 'literal', value: Number.POSITIVE_INFINITY as unknown as number },
      },
    },
    expectedMessageMatch: /duration must be a non-negative finite number/,
  },
  {
    description: 'rejects an out-of-range literal level (must be 0..1)',
    action: {
      ...baseValidAction(),
      timing: {
        ...createDefaultActionTiming(),
        level: { source: 'literal', value: 5 },
      },
    },
    expectedMessageMatch: /timing\.level must be a number between 0 and 1/,
  },
  {
    description: 'rejects a non-positive optional waitForConditionCount literal',
    action: {
      ...baseValidAction(),
      timing: {
        ...createDefaultActionTiming(),
        waitForConditionCount: { source: 'literal', value: 0 },
      },
    },
    expectedMessageMatch: /waitForConditionCount must be a positive finite number/,
  },
  ...(
    ['speed', 'size', 'fanSpread', 'panAmplitude', 'tiltAmplitude', 'panPhaseOffset'] as const
  ).map(
    (field): ParityCase => ({
      description: `rejects a non-finite literal motion pattern ${field}`,
      action: {
        ...baseValidAction(),
        effectType: 'motion-pattern',
        color: undefined,
        motionPattern: {
          pattern: { source: 'literal', value: 'custom' },
          speed: { source: 'literal', value: 0.5 },
          size: { source: 'literal', value: 30 },
          [field]: { source: 'literal', value: Number.POSITIVE_INFINITY },
        },
      },
      expectedMessageMatch: new RegExp(`motionPattern\\.${field} must be a finite number`),
    }),
  ),
  ...(
    [
      ['pan', { mode: 'absolute', pan: Infinity, tilt: 50 }],
      ['tilt', { mode: 'offset', pan: 10, tilt: -Infinity }],
      ['bearing', { mode: 'direction', bearing: Infinity, angle: 20 }],
      ['angle', { mode: 'direction', bearing: 90, angle: Number.NaN }],
    ] as const
  ).map(
    ([field, { mode, ...values }]): ParityCase => ({
      description: `rejects a non-finite literal set-position ${field}`,
      action: {
        ...baseValidAction(),
        effectType: 'set-position',
        color: undefined,
        position: {
          mode,
          ...Object.fromEntries(
            Object.entries(values).map(([key, value]) => [key, { source: 'literal', value }]),
          ),
        },
      },
      expectedMessageMatch: new RegExp(`position\\.${field} must be a finite number`),
    }),
  ),
  {
    description: 'rejects an unknown easing literal',
    action: {
      ...baseValidAction(),
      timing: { ...createDefaultActionTiming(), easing: { source: 'literal', value: 'sin-out' } },
    },
    expectedMessageMatch: /timing\.easing 'sin-out' is not a known easing/,
  },
]

describe('Cross-compiler action validation parity', () => {
  it('compiles the smallest valid cue + effect happily (sanity check)', () => {
    expect(() => NodeCueCompiler.compileCue(buildCue(baseValidAction()), 'yarg')).not.toThrow()
    expect(() => EffectCompiler.compileYargEffect(buildEffect(baseValidAction()))).not.toThrow()
  })

  it.each(['front,back,', 'front,,back', ' front , back '])(
    'compiles a group list %p with blank entries in both compilers',
    (groups) => {
      const action: ActionNode = {
        ...baseValidAction(),
        target: {
          groups: { source: 'literal', value: groups },
          filter: { source: 'literal', value: 'all' },
        },
      }
      expect(() => NodeCueCompiler.compileCue(buildCue(action), 'yarg')).not.toThrow()
      expect(() => EffectCompiler.compileYargEffect(buildEffect(action))).not.toThrow()
    },
  )

  it('compiles an action blend mode this version does not know in both compilers', () => {
    const action: ActionNode = {
      ...baseValidAction(),
      color: baseColor({ blendMode: { source: 'literal', value: 'glow' } }),
    }
    expect(() => NodeCueCompiler.compileCue(buildCue(action), 'yarg')).not.toThrow()
    expect(() => EffectCompiler.compileYargEffect(buildEffect(action))).not.toThrow()
  })

  it('compiles an action colour this version does not know in both compilers', () => {
    const action: ActionNode = {
      ...baseValidAction(),
      color: baseColor({ name: { source: 'literal', value: 'bleu' } }),
    }
    expect(() => NodeCueCompiler.compileCue(buildCue(action), 'yarg')).not.toThrow()
    expect(() => EffectCompiler.compileYargEffect(buildEffect(action))).not.toThrow()
  })

  for (const testCase of PARITY_CASES) {
    it(`${testCase.description} → both compilers reject with the same message`, () => {
      const cue = buildCue(testCase.action)
      const effect = buildEffect(testCase.action)

      let cueError: Error | null = null
      let effectError: Error | null = null
      try {
        NodeCueCompiler.compileCue(cue, 'yarg')
      } catch (e) {
        cueError = e as Error
      }
      try {
        EffectCompiler.compileYargEffect(effect)
      } catch (e) {
        effectError = e as Error
      }

      expect(cueError).toBeInstanceOf(NodeCueCompilationError)
      expect(effectError).toBeInstanceOf(EffectCompilationError)
      expect(cueError?.message).toMatch(testCase.expectedMessageMatch)
      expect(effectError?.message).toMatch(testCase.expectedMessageMatch)
      expect(cueError?.message).toBe(effectError?.message)
    })
  }
})
