/**
 * The cue file and effect file schemas read the newest file format version from
 * NODE_FILE_VERSION. This suite runs with the constant one above the build's, so a version only
 * that constant allows must validate, and the one past it must not.
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals'

jest.mock('../../../cues/types/nodeCueTypes', () => {
  const actual = jest.requireActual<typeof import('../../../cues/types/nodeCueTypes')>(
    '../../../cues/types/nodeCueTypes',
  )
  return { ...actual, NODE_FILE_VERSION: actual.NODE_FILE_VERSION + 1 }
})

import {
  __resetCueSchemaRegistryForTests,
  registerKindSchema,
  setGroupSchema,
  validatorFor,
} from '../../../cues/node/schema/cueSchemaRegistry'
import { validateEffectFile } from '../../../cues/node/schema/validation'
import { NODE_FILE_VERSION } from '../../../cues/types/nodeCueTypes'

const BUILT_VERSION = jest.requireActual<typeof import('../../../cues/types/nodeCueTypes')>(
  '../../../cues/types/nodeCueTypes',
).NODE_FILE_VERSION

const lit = (value: unknown): Record<string, unknown> => ({ source: 'literal', value })

/** A cue file with one lighting cue, held to a minimal lighting kind schema. */
const cueFile = (version: number) => ({
  version,
  mode: 'yarg',
  group: { id: 'g', name: 'G' },
  cues: [{ id: 'a', kind: 'lighting', cueType: 'Chorus' }],
})

/** An effect file whose one effect paints the front row red. */
const effectFile = (version: number) => ({
  version,
  mode: 'yarg',
  group: { id: 'fx-group', name: 'Effects' },
  effects: [
    {
      id: 'fx',
      name: 'Effect',
      mode: 'yarg',
      variables: [],
      nodes: {
        events: [],
        actions: [
          {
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
          },
        ],
        logic: [],
        effectListeners: [{ id: 'L', type: 'effect-listener' }],
      },
      connections: [{ from: 'L', to: 'A' }],
    },
  ],
})

describe('file format version in the schemas', () => {
  beforeEach(() => {
    __resetCueSchemaRegistryForTests()
    setGroupSchema({
      type: 'object',
      required: ['id', 'name'],
      additionalProperties: false,
      properties: { id: { type: 'string' }, name: { type: 'string' } },
    })
    registerKindSchema('lighting', {
      net: {
        type: 'object',
        required: ['id', 'kind', 'cueType'],
        additionalProperties: false,
        properties: {
          id: { type: 'string' },
          kind: { type: 'string', const: 'lighting' },
          cueType: { type: 'string' },
        },
      },
      audio: { type: 'object' },
    })
  })

  it('runs with the newest version one above the one this build writes', () => {
    expect(NODE_FILE_VERSION).toBe(BUILT_VERSION + 1)
  })

  it('takes a cue file up to the newest version and refuses the one past it', () => {
    const validate = validatorFor('yarg')
    expect([1, NODE_FILE_VERSION, NODE_FILE_VERSION + 1].map((v) => validate(cueFile(v)))).toEqual([
      true,
      true,
      false,
    ])
  })

  it('takes an effect file up to the newest version and refuses the one past it', () => {
    expect(validateEffectFile(effectFile(1)).errors).toEqual([])
    expect(validateEffectFile(effectFile(NODE_FILE_VERSION)).errors).toEqual([])
    expect(validateEffectFile(effectFile(NODE_FILE_VERSION + 1)).valid).toBe(false)
  })
})
