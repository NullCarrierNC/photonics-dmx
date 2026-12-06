import { describe, expect, it } from '@jest/globals'
import { validateEffectFile, validateYargEffectFile } from '../../../cues/node/schema/validation'
import { NODE_FILE_VERSION } from '../../../cues/types/nodeCueTypes'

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
      expect(result.errors).toEqual([expect.stringMatching(/^effect '.+': \/nodes\/logic\/0: /)])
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
      expect(validateEffectFile(file).valid).toBe(false)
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
    'accepts a %s effect file whose effect scopes a variable to the cue group',
    (mode) => {
      const file = fileWithLogic({ logicType: 'delay', delayTime: lit(10) }, mode)
      Object.assign(file.effects[0], {
        variables: [{ name: 'base', type: 'number', scope: 'cue-group', initialValue: 5 }],
      })
      expect(validateEffectFile(file).errors).toEqual([])
    },
  )

  it.each([1, NODE_FILE_VERSION])('accepts an effect file of format version %s', (version) => {
    const file = { ...fileWithLogic({ logicType: 'delay', delayTime: lit(10) }), version }
    expect(validateEffectFile(file).errors).toEqual([])
  })

  it.each([0, NODE_FILE_VERSION + 1, 1.5])(
    'refuses an effect file of format version %s',
    (version) => {
      const file = { ...fileWithLogic({ logicType: 'delay', delayTime: lit(10) }), version }
      expect(validateEffectFile(file).valid).toBe(false)
    },
  )
})
