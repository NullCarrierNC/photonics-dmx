/**
 * Schemas for the logic nodes that gate or steer a run in time: frame or ms gates, tempo, delay,
 * and stopping a raised effect.
 */
import { JSONSchemaType } from 'ajv'
import type {
  FrameGateLogicNode,
  TempoLogicNode,
  DelayLogicNode,
  StopEffectLogicNode,
} from '../../../types/nodeCueTypes'
import { stringIdSchema, valueSourceSchema } from '../primitives'

export const frameGateLogicSchema = {
  type: 'object',
  required: ['id', 'type', 'logicType', 'divisor'],
  additionalProperties: false,
  properties: {
    id: stringIdSchema,
    type: { type: 'string', const: 'logic' },
    logicType: { type: 'string', const: 'frame-gate' },
    label: { type: 'string', nullable: true },
    outputs: {
      type: 'array',
      nullable: true,
      items: { type: 'string' },
    },
    divisor: valueSourceSchema,
    timeBase: { type: 'string', enum: ['frames', 'ms'], nullable: true },
    openFraction: { ...valueSourceSchema, nullable: true },
    assignOpenMs: { type: 'string', nullable: true },
  },
} as unknown as JSONSchemaType<FrameGateLogicNode>

export const tempoLogicSchema = {
  type: 'object',
  required: ['id', 'type', 'logicType', 'assignBeatMs'],
  additionalProperties: false,
  properties: {
    id: stringIdSchema,
    type: { type: 'string', const: 'logic' },
    logicType: { type: 'string', const: 'tempo' },
    label: { type: 'string', nullable: true },
    outputs: {
      type: 'array',
      nullable: true,
      items: { type: 'string' },
    },
    assignBeatMs: { type: 'string' },
    assignBarMs: { type: 'string', nullable: true },
    assignPhraseMs: { type: 'string', nullable: true },
    beatsPerBar: { ...valueSourceSchema, nullable: true },
    barsPerPhrase: { ...valueSourceSchema, nullable: true },
    minBeatMs: { ...valueSourceSchema, nullable: true },
    maxBeatMs: { ...valueSourceSchema, nullable: true },
    fallbackBeatMs: { ...valueSourceSchema, nullable: true },
    assignCycles: { type: 'string', nullable: true },
    cycleBands: {
      type: 'array',
      nullable: true,
      items: { type: 'number' },
    },
    cycleValues: {
      type: 'array',
      nullable: true,
      items: { type: 'number' },
    },
  },
} as unknown as JSONSchemaType<TempoLogicNode>

export const delayLogicSchema = {
  type: 'object',
  required: ['id', 'type', 'logicType', 'delayTime'],
  additionalProperties: false,
  properties: {
    id: stringIdSchema,
    type: { type: 'string', const: 'logic' },
    logicType: { type: 'string', const: 'delay' },
    label: { type: 'string', nullable: true },
    outputs: {
      type: 'array',
      nullable: true,
      items: { type: 'string' },
    },
    delayTime: valueSourceSchema,
  },
} as unknown as JSONSchemaType<DelayLogicNode>

export const stopEffectLogicSchema = {
  type: 'object',
  required: ['id', 'type', 'logicType', 'raiserId'],
  additionalProperties: false,
  properties: {
    id: stringIdSchema,
    type: { type: 'string', const: 'logic' },
    logicType: { type: 'string', const: 'stop-effect' },
    label: { type: 'string', nullable: true },
    outputs: {
      type: 'array',
      nullable: true,
      items: { type: 'string' },
    },
    raiserId: stringIdSchema,
  },
} as unknown as JSONSchemaType<StopEffectLogicNode>
