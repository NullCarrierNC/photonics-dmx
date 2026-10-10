import { describe, expect, it } from '@jest/globals'
import {
  validateAudioEffectFile,
  validateAudioNodeCueFile,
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

describe('cue ids in one file', () => {
  const lighting = (cueType: CueType): NetNodeCueDefinition => ({
    kind: 'lighting',
    id: 'shared',
    name: cueType,
    cueType,
    style: 'primary',
    nodes: { events: [called], actions: [paint('a')] },
    connections: [{ from: 'called', to: 'a' }],
  })
  const fileOf = (cues: NetNodeCueDefinition[]) => ({
    version: 1,
    mode: 'yarg',
    group: { id: 'g', name: 'G' },
    cues,
  })

  it('refuses two lighting cues with one id', () => {
    const result = validateYargNodeCueFile(
      fileOf([lighting(CueType.Verse), lighting(CueType.Chorus)]),
    )
    expect(result.valid).toBe(false)
    expect(result.errors).toContain("Duplicate cue id 'shared' in group 'G'.")
  })

  it('refuses a lighting cue and a motion cue with one id', () => {
    const verse = lighting(CueType.Verse)
    const motion: NetNodeCueDefinition = {
      kind: 'motion',
      id: verse.id,
      name: 'Move',
      nodes: verse.nodes,
      connections: verse.connections,
    }
    const result = validateYargNodeCueFile(fileOf([verse, motion]))
    expect(result.valid).toBe(false)
    expect(result.errors).toContain("Duplicate cue id 'shared' in group 'G'.")
  })

  it('refuses two audio lighting cues with one id', () => {
    const audioCue = (cueTypeId: string) => ({
      kind: 'lighting',
      id: 'shared',
      name: cueTypeId,
      cueTypeId,
      style: 'primary',
      nodes: {
        events: [
          { id: 'beat', type: 'event', eventType: 'beat', threshold: 0.5, triggerMode: 'edge' },
        ],
        actions: [paint('a')],
      },
      connections: [{ from: 'beat', to: 'a' }],
    })
    const result = validateAudioNodeCueFile({
      version: 1,
      mode: 'audio',
      group: { id: 'g', name: 'G' },
      cues: [audioCue('custom-one'), audioCue('custom-two')],
    })
    expect(result.valid).toBe(false)
    expect(result.errors).toContain("Duplicate cue id 'shared' in group 'G'.")
  })
})

describe('effect references in one cue', () => {
  const withEffects = (effects: Array<{ effectFileId: string; effectId: string }>) => {
    const file = cueFile({ events: [called], actions: [paint('a')] })
    return {
      ...file,
      cues: file.cues.map((cue) => ({
        ...cue,
        effects: effects.map((effect) => ({ ...effect, name: effect.effectId })),
      })),
    }
  }

  it('refuses two references with one effect id', () => {
    const result = validateYargNodeCueFile(
      withEffects([
        { effectFileId: 'core', effectId: 'flash' },
        { effectFileId: 'extra', effectId: 'flash' },
      ]),
    )
    expect(result.valid).toBe(false)
    expect(result.errors).toContain("cue 'Cue': Duplicate effect reference: 'flash'")
  })

  it('accepts references to two effect ids', () => {
    const result = validateYargNodeCueFile(
      withEffects([
        { effectFileId: 'core', effectId: 'flash' },
        { effectFileId: 'extra', effectId: 'sweep' },
      ]),
    )
    expect(result.valid).toBe(true)
  })
})
