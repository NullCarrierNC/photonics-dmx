import { describe, expect, it } from '@jest/globals'
import {
  validateAudioEffectFile,
  validateYargEffectFile,
  validateYargNodeCueFile,
} from '../../../cues/node/schema/validation'
import { CueType } from '../../../cues/types/cueTypes'
import type {
  ActionNode,
  LogicNode,
  NetNodeCueDefinition,
  NodeGraph,
  NetEventNode,
} from '../../../cues/types/nodeCueTypes'

const paint = (id: string): ActionNode => ({
  id,
  type: 'action',
  effectType: 'set-color',
  target: {
    groups: { source: 'literal', value: 'front' },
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
})

const addOne = (id: string): LogicNode => ({
  id,
  type: 'logic',
  logicType: 'math',
  operator: 'add',
  left: { source: 'literal', value: 1 },
  right: { source: 'literal', value: 1 },
  assignTo: 'x',
})

const cueFile = (nodes: NodeGraph<NetEventNode, ActionNode>) => {
  const cue: NetNodeCueDefinition = {
    kind: 'lighting',
    id: 'cue',
    name: 'Cue',
    cueType: CueType.Verse,
    style: 'primary',
    variables: [{ name: 'x', type: 'number', scope: 'cue', initialValue: 0 }],
    nodes,
    connections: [{ from: 'called', to: 'a' }],
  }
  return { version: 1, mode: 'yarg', group: { id: 'g', name: 'G' }, cues: [cue] }
}

const effectFile = (mode: 'yarg' | 'audio', nodes: NodeGraph<NetEventNode, ActionNode>) => ({
  version: 1,
  mode,
  group: { id: 'g', name: 'G' },
  effects: [{ id: 'effect', name: 'Effect', mode, nodes, connections: [] }],
})

const called: NetEventNode = { id: 'called', type: 'event', eventType: 'cue-called' }

describe('node ids in one graph', () => {
  it('refuses two actions with one id in a cue', () => {
    const result = validateYargNodeCueFile(
      cueFile({ events: [called], actions: [paint('a'), paint('a')] }),
    )
    expect(result.valid).toBe(false)
    expect(result.errors).toContain("cue 'Cue': Duplicate node id: 'a'")
  })

  it('refuses an action and a logic node with one id in a cue', () => {
    const result = validateYargNodeCueFile(
      cueFile({ events: [called], actions: [paint('a')], logic: [addOne('a')] }),
    )
    expect(result.valid).toBe(false)
    expect(result.errors).toContain("cue 'Cue': Duplicate node id: 'a'")
  })

  it('accepts a cue whose node ids differ', () => {
    const result = validateYargNodeCueFile(
      cueFile({ events: [called], actions: [paint('a')], logic: [addOne('b')] }),
    )
    expect(result.valid).toBe(true)
  })

  it.each([
    ['YARG', 'yarg', validateYargEffectFile],
    ['Audio', 'audio', validateAudioEffectFile],
  ] as const)(
    'refuses an effect whose logic node reuses an action id (%s)',
    (_label, mode, validate) => {
      const result = validate(
        effectFile(mode, { events: [], actions: [paint('a')], logic: [addOne('a')] }),
      )
      expect(result.valid).toBe(false)
      expect(result.errors).toContain("effect 'Effect': Duplicate node id: 'a'")
    },
  )
})

describe('variable names in one effect', () => {
  it.each([
    ['YARG', 'yarg', validateYargEffectFile],
    ['Audio', 'audio', validateAudioEffectFile],
  ] as const)(
    'refuses an effect declaring one variable name twice (%s)',
    (_label, mode, validate) => {
      const file = effectFile(mode, { events: [], actions: [paint('a')] })
      const result = validate({
        ...file,
        effects: file.effects.map((effect) => ({
          ...effect,
          variables: [
            { name: 'level', type: 'number', scope: 'cue', initialValue: 0 },
            { name: 'level', type: 'number', scope: 'cue', initialValue: 1 },
          ],
        })),
      })
      expect(result.valid).toBe(false)
      expect(result.errors).toContain("effect 'Effect': Duplicate variable name: 'level'")
    },
  )
})
