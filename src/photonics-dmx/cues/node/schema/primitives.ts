import { JSONSchemaType } from 'ajv'
import {
  ActionTimingConfig,
  EffectReference,
  EventDefinition,
  NodeActionConfig,
  NodeMotionPatternSetting,
  NodePositionSetting,
  RESERVED_VARIABLE_NAMES,
  VARIABLE_NAME_PATTERN,
  VARIABLE_SCOPES,
  ValueSource,
  ColorListValueSource,
  VariableDefinition,
} from '../../types/nodeCueTypes'
export const stringIdSchema: JSONSchemaType<string> = {
  type: 'string',
  minLength: 1,
  maxLength: 128,
}

export const valueSourceSchema: JSONSchemaType<ValueSource> = {
  type: 'object',
  required: ['source'],
  additionalProperties: false,
  properties: {
    source: { type: 'string', enum: ['literal', 'variable'] },
    value: { type: ['number', 'boolean', 'string'], nullable: true },
    name: { type: 'string', nullable: true },
    // fallback accepted for backwards compatibility with existing cue files; ignored at runtime
    fallback: { type: ['number', 'boolean', 'string'], nullable: true },
  },
  allOf: [
    {
      if: {
        properties: {
          source: { const: 'literal' },
        },
      },
      then: {
        required: ['value'],
      },
    },
    {
      if: {
        properties: {
          source: { const: 'variable' },
        },
      },
      then: {
        required: ['name'],
      },
    },
  ],
} as unknown as JSONSchemaType<ValueSource>

// A ValueSource constrained to a colour palette: either an inline list of colour names or a
// reference to a color-array variable. A name this build does not know passes here, and validation
// warns about it.
export const colorArrayValueSourceSchema = {
  oneOf: [
    {
      type: 'object',
      required: ['source', 'value'],
      additionalProperties: false,
      properties: {
        source: { type: 'string', const: 'literal' },
        value: {
          type: 'array',
          minItems: 1,
          items: { type: 'string' },
        },
      },
    },
    {
      type: 'object',
      required: ['source', 'name'],
      additionalProperties: false,
      properties: {
        source: { type: 'string', const: 'variable' },
        name: { type: 'string' },
      },
    },
  ],
} as unknown as JSONSchemaType<ColorListValueSource>

export const colorSchema: JSONSchemaType<{
  name: ValueSource
  brightness: ValueSource
  blendMode?: ValueSource
  opacity?: ValueSource
}> = {
  type: 'object',
  required: ['name', 'brightness'],
  additionalProperties: false,
  properties: {
    name: valueSourceSchema,
    brightness: valueSourceSchema,
    blendMode: { ...valueSourceSchema, nullable: true },
    opacity: { ...valueSourceSchema, nullable: true },
  },
} as unknown as JSONSchemaType<{
  name: ValueSource
  brightness: ValueSource
  blendMode?: ValueSource
  opacity?: ValueSource
}>

export const positionSchema = {
  oneOf: [
    {
      type: 'object',
      additionalProperties: false,
      required: ['pan', 'tilt'],
      properties: {
        pan: valueSourceSchema,
        tilt: valueSourceSchema,
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['mode', 'bearing', 'angle'],
      properties: {
        mode: { type: 'string', const: 'direction' },
        bearing: valueSourceSchema,
        angle: valueSourceSchema,
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['mode', 'pan', 'tilt'],
      properties: {
        mode: { type: 'string', const: 'offset' },
        pan: valueSourceSchema,
        tilt: valueSourceSchema,
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['mode', 'pan', 'tilt'],
      properties: {
        mode: { type: 'string', const: 'absolute' },
        pan: valueSourceSchema,
        tilt: valueSourceSchema,
      },
    },
  ],
} as unknown as JSONSchemaType<NodePositionSetting>

export const motionPatternSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['pattern', 'speed', 'size'],
  properties: {
    pattern: valueSourceSchema,
    speed: valueSourceSchema,
    size: valueSourceSchema,
    bearing: { ...valueSourceSchema, nullable: true },
    fanSpread: { ...valueSourceSchema, nullable: true },
    linearSweepAxis: { ...valueSourceSchema, nullable: true },
    panWaveform: { ...valueSourceSchema, nullable: true },
    tiltWaveform: { ...valueSourceSchema, nullable: true },
    panAmplitude: { ...valueSourceSchema, nullable: true },
    tiltAmplitude: { ...valueSourceSchema, nullable: true },
    panPhaseOffset: { ...valueSourceSchema, nullable: true },
    reverse: { ...valueSourceSchema, nullable: true },
  },
} as unknown as JSONSchemaType<NodeMotionPatternSetting>

export const timingSchema: JSONSchemaType<ActionTimingConfig> = {
  type: 'object',
  required: ['waitForCondition', 'waitForTime', 'duration', 'waitUntilCondition', 'waitUntilTime'],
  additionalProperties: false,
  properties: {
    waitForCondition: valueSourceSchema,
    waitForTime: valueSourceSchema,
    waitForConditionCount: { ...valueSourceSchema, nullable: true },
    duration: valueSourceSchema,
    waitUntilCondition: valueSourceSchema,
    waitUntilTime: valueSourceSchema,
    waitUntilConditionCount: { ...valueSourceSchema, nullable: true },
    easing: { ...valueSourceSchema, nullable: true },
    level: { ...valueSourceSchema, nullable: true },
  },
} as unknown as JSONSchemaType<ActionTimingConfig>

export const actionConfigSchema: JSONSchemaType<NodeActionConfig> = {
  type: 'object',
  additionalProperties: false,
  required: [],
  properties: {
    custom: { type: 'object', nullable: true, additionalProperties: true },
  },
}

export const variableDefinitionSchema = {
  type: 'object',
  required: ['name', 'type', 'scope', 'initialValue'],
  additionalProperties: false,
  properties: {
    name: {
      type: 'string',
      minLength: 1,
      pattern: VARIABLE_NAME_PATTERN.source,
      not: { enum: [...RESERVED_VARIABLE_NAMES] },
    },
    type: {
      type: 'string',
      enum: [
        'number',
        'boolean',
        'string',
        'color',
        'light-array',
        'color-array',
        'cue-type',
        'event',
      ],
    },
    scope: { type: 'string', enum: [...VARIABLE_SCOPES] },
    initialValue: { type: ['number', 'boolean', 'string', 'array'] },
    description: { type: 'string', nullable: true },
    isParameter: { type: 'boolean', nullable: true },
    validValues: { type: 'array', items: { type: 'string' }, nullable: true },
    formerNames: { type: 'array', items: { type: 'string' }, nullable: true },
  },
  // Each type starts as a value of that type, the same rule the editor applies before saving. An
  // older file that breaks it is brought onto it as it loads. A colour name this build does not
  // know passes here, and validation warns about it.
  allOf: [
    {
      if: { properties: { type: { const: 'color-array' } } },
      then: { properties: { initialValue: { type: 'array', items: { type: 'string' } } } },
    },
    {
      if: { properties: { type: { const: 'light-array' } } },
      then: { properties: { initialValue: { type: 'array', maxItems: 0 } } },
    },
    {
      if: { properties: { type: { const: 'color' } } },
      then: { properties: { initialValue: { type: 'string' } } },
    },
    {
      if: { properties: { type: { const: 'number' } } },
      then: { properties: { initialValue: { type: 'number' } } },
    },
    {
      if: { properties: { type: { const: 'boolean' } } },
      then: { properties: { initialValue: { type: 'boolean' } } },
    },
    {
      if: { properties: { type: { enum: ['string', 'cue-type', 'event'] } } },
      then: { properties: { initialValue: { type: 'string' } } },
    },
  ],
} as unknown as JSONSchemaType<VariableDefinition>

export const eventDefinitionSchema: JSONSchemaType<EventDefinition> = {
  type: 'object',
  required: ['name'],
  additionalProperties: false,
  properties: {
    name: { type: 'string', minLength: 1, pattern: VARIABLE_NAME_PATTERN.source },
    description: { type: 'string', nullable: true },
  },
}

export const effectReferenceSchema: JSONSchemaType<EffectReference> = {
  type: 'object',
  required: ['effectId', 'effectFileId', 'name'],
  additionalProperties: false,
  properties: {
    effectId: { type: 'string', minLength: 1 },
    effectFileId: { type: 'string', minLength: 1 },
    name: { type: 'string', minLength: 1 },
  },
}
