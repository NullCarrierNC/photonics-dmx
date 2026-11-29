import { JSONSchemaType } from 'ajv'
import {
  NODE_FILE_VERSION,
  type AudioEffectDefinition,
  type EffectGroupMeta,
  type EffectMode,
  type YargEffectDefinition,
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
 * which appears on the file and again on each effect it carries, so both come from here. Each
 * effect is checked on its own against {@link buildEffectSchema}.
 */
const buildEffectFileSchema = (mode: EffectMode): Record<string, unknown> => ({
  type: 'object',
  required: ['version', 'mode', 'group', 'effects'],
  additionalProperties: false,
  properties: {
    version: { type: 'integer', minimum: 1, maximum: NODE_FILE_VERSION },
    mode: { type: 'string', const: mode },
    group: effectGroupMetaSchema,
    effects: { type: 'array', minItems: 1, items: { type: 'object' } },
    bundled: { type: 'boolean', nullable: true },
    cueVersion: { type: 'integer', nullable: true, minimum: 1 },
  },
})

/**
 * One effect of an effect tree. Its nodes are checked against the node buckets a cue graph uses,
 * with the tree's own event shape, and its variables against the variable definition schema. The
 * graph's shape (entry points, reachability) is checked when the effect compiler builds it.
 */
const buildEffectSchema = (mode: EffectMode): Record<string, unknown> => ({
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
})

export const validateYargEffectSchema = ajv.compile(buildEffectFileSchema('yarg'))
export const validateAudioEffectSchema = ajv.compile(buildEffectFileSchema('audio'))
export const validateYargEffectDefinition = ajv.compile<YargEffectDefinition>(
  buildEffectSchema('yarg') as unknown as JSONSchemaType<YargEffectDefinition>,
)
export const validateAudioEffectDefinition = ajv.compile<AudioEffectDefinition>(
  buildEffectSchema('audio') as unknown as JSONSchemaType<AudioEffectDefinition>,
)
