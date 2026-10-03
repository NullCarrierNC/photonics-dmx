import { describe, expect, it } from '@jest/globals'
import {
  validateYargEffectFile,
  validateYargNodeCueFile,
} from '../../../cues/node/schema/validation'

const lit = (value: unknown): Record<string, unknown> => ({ source: 'literal', value })
const unnamed = { source: 'variable', name: '' }

const paint = (layer: Record<string, unknown>): Record<string, unknown> => ({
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
  layer,
})

const cueFile = (actionLayer: Record<string, unknown>, logic: Record<string, unknown>) => ({
  version: 1,
  mode: 'yarg',
  group: { id: 'g', name: 'g' },
  cues: [
    {
      id: 'c',
      name: 'c',
      kind: 'lighting',
      cueType: 'Verse',
      style: 'primary',
      variables: [{ name: 'n', type: 'number', scope: 'cue', initialValue: 0 }],
      nodes: {
        events: [{ id: 'E', type: 'event', eventType: 'cue-started' }],
        actions: [paint(actionLayer)],
        logic: [{ id: 'M', type: 'logic', ...logic }],
      },
      connections: [
        { from: 'E', to: 'M' },
        { from: 'M', to: 'A' },
      ],
    },
  ],
})

const math = (left: Record<string, unknown>): Record<string, unknown> => ({
  logicType: 'math',
  operator: 'add',
  left,
  right: lit(1),
  assignTo: 'n',
})

const warningsOf = (result: { valid: boolean; warnings?: string[] }): string[] =>
  result.valid ? result.warnings ?? [] : ['invalid']

describe('a field that names no variable', () => {
  it('warns for an action field', () => {
    expect(warningsOf(validateYargNodeCueFile(cueFile(unnamed, math(lit(1)))))).toEqual([
      "cue 'c': action 'A' layer names no variable.",
    ])
  })

  it('warns for a logic node field', () => {
    expect(warningsOf(validateYargNodeCueFile(cueFile(lit(1), math(unnamed))))).toEqual([
      "cue 'c': math 'M' left names no variable.",
    ])
  })

  it('warns for a field nested in a logic node', () => {
    const variable = {
      logicType: 'variable',
      mode: 'set',
      varName: 'n',
      valueType: 'number',
      value: lit(0),
      assignments: [{ varName: 'n', valueType: 'number', value: unnamed }],
    }
    expect(warningsOf(validateYargNodeCueFile(cueFile(lit(1), variable)))).toEqual([
      "cue 'c': variable 'M' assignments[0].value names no variable.",
    ])
  })

  it('warns for a logic node field in an effect', () => {
    const file = {
      version: 1,
      mode: 'yarg',
      group: { id: 'fx', name: 'fx' },
      effects: [
        {
          id: 'e',
          name: 'e',
          mode: 'yarg',
          variables: [{ name: 'n', type: 'number', scope: 'cue', initialValue: 0 }],
          nodes: {
            events: [],
            actions: [paint(lit(1))],
            logic: [{ id: 'M', type: 'logic', ...math(unnamed) }],
            effectListeners: [{ id: 'L', type: 'effect-listener' }],
          },
          connections: [
            { from: 'L', to: 'M' },
            { from: 'M', to: 'A' },
          ],
        },
      ],
    }
    expect(warningsOf(validateYargEffectFile(file))).toEqual([
      "effect 'e': math 'M' left names no variable.",
    ])
  })
})
