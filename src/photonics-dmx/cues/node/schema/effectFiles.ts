import { JSONSchemaType } from 'ajv'
import type {
  AudioEffectFile,
  EffectGroupMeta,
  EffectMode,
  YargEffectFile,
} from '../../types/nodeCueTypes'
import { ajv } from './helpers'
import { stringIdSchema, variableDefinitionSchema } from './primitives'
import { nodeBuckets } from './cueSchemaBuilder'
import { audioEventItems, netEventItems } from './cueFiles'

const effectGroupMetaSchema: JSONSchemaType<EffectGroupMeta> = {
  type: 'object',
  required: ['id', 'name'],
  additionalProperties: false,
  properties: {
    id: stringIdSchema,
    name: { type: 'string', minLength: 1 },
    description: { type: 'string', nullable: true },
  },
}

/**
 * An effect file envelope for one effect tree. The two trees on disk differ only by the `mode` const,
 * which appears on the file and again on each effect it carries, so both come from here.
 *
 * An effect's nodes are checked against the node buckets a cue graph uses, with the tree's own
 * event shape, and its variables against the variable definition schema. The graph's shape (entry
 * points, reachability) is checked when the effect compiler builds it.
 */
const buildEffectFileSchema = (mode: EffectMode): Record<string, unknown> => ({
  type: 'object',
  required: ['version', 'mode', 'group', 'effects'],
  additionalProperties: false,
  properties: {
    version: { type: 'integer', enum: [1, 2] },
    mode: { type: 'string', const: mode },
    group: effectGroupMetaSchema,
    effects: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        required: ['id', 'name', 'mode'],
        additionalProperties: true,
        properties: {
          id: stringIdSchema,
          name: { type: 'string', minLength: 1 },
          mode: { type: 'string', const: mode },
          description: { type: 'string', nullable: true },
          nodes: {
            ...nodeBuckets(mode === 'yarg' ? netEventItems : audioEventItems, 0),
            nullable: true,
          },
          connections: { type: 'array', nullable: true },
          layout: { type: 'object', nullable: true },
          variables: { type: 'array', nullable: true, items: variableDefinitionSchema },
          events: { type: 'array', nullable: true },
        },
      },
    },
    bundled: { type: 'boolean', nullable: true },
    cueVersion: { type: 'integer', nullable: true, minimum: 1 },
  },
})

export const validateYargEffectSchema = ajv.compile<YargEffectFile>(
  buildEffectFileSchema('yarg') as unknown as JSONSchemaType<YargEffectFile>,
)
export const validateAudioEffectSchema = ajv.compile<AudioEffectFile>(
  buildEffectFileSchema('audio') as unknown as JSONSchemaType<AudioEffectFile>,
)
