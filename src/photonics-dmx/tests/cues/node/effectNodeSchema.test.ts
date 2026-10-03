import { describe, expect, it } from '@jest/globals'
import {
  validateEffectFile,
  validateEffectFileInFolder,
  validateYargEffectFile,
} from '../../../cues/node/schema/validation'

const lit = (value: unknown): Record<string, unknown> => ({ source: 'literal', value })

const paint = {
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
  layer: lit(1),
}

/** A yarg effect file whose one effect runs `logic` between its listener and its action. */
const fileWithLogic = (logic: Record<string, unknown>, mode: 'yarg' | 'audio' = 'yarg') => ({
  version: 1,
  mode,
  group: { id: 'fx-group', name: 'Effects' },
  effects: [
    {
      id: 'fx',
      name: 'Effect',
      mode,
      variables: [],
      nodes: {
        events: [],
        actions: [structuredClone(paint)],
        logic: [{ id: 'N', type: 'logic', ...logic }],
        effectListeners: [{ id: 'L', type: 'effect-listener' }],
      },
      connections: [
        { from: 'L', to: 'N' },
        { from: 'N', to: 'A' },
      ],
    },
  ],
})

describe('effect file node schema', () => {
  it.each(['constructor', 'toString', '__proto__', 'no-such-node'])(
    "refuses a logic node of type '%s'",
    (logicType) => {
      const result = validateYargEffectFile(fileWithLogic({ logicType }))
      expect(result.valid).toBe(false)
      expect(result.errors.some((e) => e.startsWith('/effects/0/nodes/logic/0'))).toBe(true)
    },
  )

  it('refuses a math node with no right operand', () => {
    const result = validateEffectFile(
      fileWithLogic({ logicType: 'math', operator: 'add', left: lit(1), assignTo: 'n' }),
    )
    expect(result.valid).toBe(false)
  })

  it('refuses an action with no target in either effect tree', () => {
    for (const mode of ['yarg', 'audio'] as const) {
      const file = fileWithLogic({ logicType: 'delay', delayTime: lit(10) }, mode)
      delete (file.effects[0].nodes.actions[0] as Record<string, unknown>).target
      expect(validateEffectFileInFolder(mode, file).valid).toBe(false)
    }
  })

  it('refuses a node bucket effects do not have', () => {
    const file = fileWithLogic({ logicType: 'delay', delayTime: lit(10) })
    Object.assign(file.effects[0].nodes, { triggers: [] })
    expect(validateYargEffectFile(file).valid).toBe(false)
  })

  it('accepts a well formed logic node', () => {
    const result = validateYargEffectFile(
      fileWithLogic({
        logicType: 'math',
        operator: 'add',
        left: lit(1),
        right: lit(2),
        assignTo: 'n',
      }),
    )
    expect(result.errors).toEqual([])
  })

  it.each(['yarg', 'audio'] as const)(
    'refuses a %s effect variable scoped to the cue group',
    (mode) => {
      const file = fileWithLogic({ logicType: 'delay', delayTime: lit(10) }, mode)
      Object.assign(file.effects[0], {
        variables: [{ name: 'base', type: 'number', scope: 'cue-group', initialValue: 5 }],
      })
      expect(validateEffectFileInFolder(mode, file).errors).toEqual([
        "effect 'Effect': variable 'base' is scoped to the cue group, which an effect does not have. Scope it to the cue.",
      ])
    },
  )
})
