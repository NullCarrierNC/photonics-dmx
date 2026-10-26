/**
 * Factory defaults for every logic node type, keyed by logicType, and the logic types each editor
 * mode offers.
 */
import type {
  ArrayLengthLogicNode,
  BuildRingLogicNode,
  ClampLogicNode,
  ColorFromIndexLogicNode,
  ConcatColorsLogicNode,
  ConcatLightsLogicNode,
  ConditionalLogicNode,
  ConfigDataLogicNode,
  CreatePairsLogicNode,
  CueDataLogicNode,
  DebuggerLogicNode,
  DelayLogicNode,
  ExpressionLogicNode,
  ForEachLightLogicNode,
  FrameGateLogicNode,
  IndexedVariableLogicNode,
  LedChangedLogicNode,
  LightsFromIndexLogicNode,
  LogicNode,
  MathLogicNode,
  PulseLogicNode,
  RandomLogicNode,
  ReverseColorsLogicNode,
  ReverseLightsLogicNode,
  SelectFromListLogicNode,
  ShuffleColorsLogicNode,
  ShuffleLightsLogicNode,
  StopEffectLogicNode,
  TempoLogicNode,
  VariableLogicNode,
} from '../../../../../photonics-dmx/cues/types/nodeCueTypes'
import {
  LOGIC_NODE_META,
  NODE_LOGIC_TYPES,
} from '../../../../../photonics-dmx/cues/types/nodeCueTypes'
import type { EditorMode } from './types'

/** Factory defaults for every logic node type, keyed by logicType. Pure in `id` (no hook state), so
 *  it lives at module scope and is reused by the palette hook and tests. */
export const LOGIC_NODE_FACTORIES: Record<LogicNode['logicType'], (id: string) => LogicNode> = {
  'variable': (id) =>
    ({
      id,
      type: 'logic',
      logicType: 'variable',
      label: 'variable',
      outputs: [],
      mode: 'set',
      varName: 'var1',
      valueType: 'number',
      value: { source: 'literal', value: 0 },
    }) satisfies VariableLogicNode,
  'math': (id) =>
    ({
      id,
      type: 'logic',
      logicType: 'math',
      label: 'math',
      outputs: [],
      operator: 'add',
      left: { source: 'literal', value: 0 },
      right: { source: 'literal', value: 0 },
      assignTo: 'result',
    }) satisfies MathLogicNode,
  'expression': (id) =>
    ({
      id,
      type: 'logic',
      logicType: 'expression',
      label: 'expression',
      outputs: [],
      expression: '0',
      assignTo: 'result',
    }) satisfies ExpressionLogicNode,
  'frame-gate': (id) =>
    ({
      id,
      type: 'logic',
      logicType: 'frame-gate',
      label: 'frame-gate',
      outputs: [],
      divisor: { source: 'literal', value: 4 },
    }) satisfies FrameGateLogicNode,
  'tempo': (id) =>
    ({
      id,
      type: 'logic',
      logicType: 'tempo',
      label: 'tempo',
      outputs: [],
      assignBeatMs: 'beat_ms',
      assignBarMs: 'bar_ms',
      assignPhraseMs: 'phrase_ms',
    }) satisfies TempoLogicNode,
  'clamp': (id) =>
    ({
      id,
      type: 'logic',
      logicType: 'clamp',
      label: 'clamp',
      outputs: [],
      value: { source: 'literal', value: 0 },
      min: { source: 'literal', value: 0 },
      max: { source: 'literal', value: 1 },
      assignTo: 'result',
    }) satisfies ClampLogicNode,
  'select-from-list': (id) =>
    ({
      id,
      type: 'logic',
      logicType: 'select-from-list',
      label: 'select-from-list',
      outputs: [],
      list: [0, 1, 2],
      index: { source: 'literal', value: 0 },
      assignTo: 'result',
    }) satisfies SelectFromListLogicNode,
  'pulse': (id) =>
    ({
      id,
      type: 'logic',
      logicType: 'pulse',
      label: 'pulse',
      outputs: [],
      interval: { source: 'literal', value: 500 },
      anchorVar: 'pulseAnchor',
      assignTo: 'pulseIndex',
      assignPhase: 'pulsePhase',
    }) satisfies PulseLogicNode,
  'cue-data': (id) =>
    ({
      id,
      type: 'logic',
      logicType: 'cue-data',
      label: 'cue-data',
      outputs: [],
      dataProperty: 'execution-count',
      assignTo: undefined,
    }) satisfies CueDataLogicNode as LogicNode,
  'config-data': (id) =>
    ({
      id,
      type: 'logic',
      logicType: 'config-data',
      label: 'config-data',
      outputs: [],
      dataProperty: 'total-lights',
      assignTo: undefined,
    }) satisfies ConfigDataLogicNode as LogicNode,
  'lights-from-index': (id) =>
    ({
      id,
      type: 'logic',
      logicType: 'lights-from-index',
      label: 'lights-from-index',
      outputs: [],
      sourceVariable: '',
      index: { source: 'literal', value: 0 },
      assignTo: '',
    }) satisfies LightsFromIndexLogicNode as LogicNode,
  'color-from-index': (id) =>
    ({
      id,
      type: 'logic',
      logicType: 'color-from-index',
      label: 'color-from-index',
      outputs: [],
      colors: { source: 'literal', value: ['blue'] },
      index: { source: 'literal', value: 0 },
      assignTo: '',
    }) satisfies ColorFromIndexLogicNode as LogicNode,
  'reverse-colors': (id) =>
    ({
      id,
      type: 'logic',
      logicType: 'reverse-colors',
      label: 'reverse-colors',
      outputs: [],
      sourceVariable: '',
      assignTo: '',
    }) satisfies ReverseColorsLogicNode as LogicNode,
  'concat-colors': (id) =>
    ({
      id,
      type: 'logic',
      logicType: 'concat-colors',
      label: 'concat-colors',
      outputs: [],
      sourceVariables: [],
      assignTo: '',
    }) satisfies ConcatColorsLogicNode as LogicNode,
  'shuffle-colors': (id) =>
    ({
      id,
      type: 'logic',
      logicType: 'shuffle-colors',
      label: 'shuffle-colors',
      outputs: [],
      sourceVariable: '',
      assignTo: '',
    }) satisfies ShuffleColorsLogicNode as LogicNode,
  'array-length': (id) =>
    ({
      id,
      type: 'logic',
      logicType: 'array-length',
      label: 'array-length',
      outputs: [],
      sourceVariable: '',
      assignTo: '',
    }) satisfies ArrayLengthLogicNode as LogicNode,
  'reverse-lights': (id) =>
    ({
      id,
      type: 'logic',
      logicType: 'reverse-lights',
      label: 'reverse-lights',
      outputs: [],
      sourceVariable: '',
      assignTo: '',
    }) satisfies ReverseLightsLogicNode as LogicNode,
  'create-pairs': (id) =>
    ({
      id,
      type: 'logic',
      logicType: 'create-pairs',
      label: 'create-pairs',
      outputs: [],
      pairType: 'opposite',
      sourceVariable: '',
      assignTo: '',
    }) satisfies CreatePairsLogicNode as LogicNode,
  'concat-lights': (id) =>
    ({
      id,
      type: 'logic',
      logicType: 'concat-lights',
      label: 'concat-lights',
      outputs: [],
      sourceVariables: [],
      assignTo: '',
    }) satisfies ConcatLightsLogicNode as LogicNode,
  'build-ring': (id) =>
    ({
      id,
      type: 'logic',
      logicType: 'build-ring',
      label: 'build-ring',
      outputs: [],
      assignTo: '',
      assignGroupSize: '',
    }) satisfies BuildRingLogicNode as LogicNode,
  'delay': (id) =>
    ({
      id,
      type: 'logic',
      logicType: 'delay',
      label: 'delay',
      outputs: [],
      delayTime: { source: 'literal', value: 1000 },
    }) satisfies DelayLogicNode as LogicNode,
  'stop-effect': (id) =>
    ({
      id,
      type: 'logic',
      logicType: 'stop-effect',
      label: 'stop-effect',
      outputs: [],
      raiserId: '',
    }) satisfies StopEffectLogicNode as LogicNode,
  'debugger': (id) =>
    ({
      id,
      type: 'logic',
      logicType: 'debugger',
      label: 'debugger',
      outputs: [],
      message: { source: 'literal', value: 'Debug message' },
      variablesToLog: [],
    }) satisfies DebuggerLogicNode as LogicNode,
  'conditional': (id) =>
    ({
      id,
      type: 'logic',
      logicType: 'conditional',
      label: 'conditional',
      outputs: [],
      comparator: '>',
      left: { source: 'literal', value: 0 },
      right: { source: 'literal', value: 0 },
    }) satisfies ConditionalLogicNode,
  'random': (id) =>
    ({
      id,
      type: 'logic',
      logicType: 'random',
      label: 'random',
      outputs: [],
      mode: 'random-integer',
      min: { source: 'literal', value: 0 },
      max: { source: 'literal', value: 1 },
      assignTo: '',
    }) satisfies RandomLogicNode as LogicNode,
  'shuffle-lights': (id) =>
    ({
      id,
      type: 'logic',
      logicType: 'shuffle-lights',
      label: 'shuffle-lights',
      outputs: [],
      sourceVariable: '',
      assignTo: '',
    }) satisfies ShuffleLightsLogicNode as LogicNode,
  'for-each-light': (id) =>
    ({
      id,
      type: 'logic',
      logicType: 'for-each-light',
      label: 'for-each-light',
      outputs: [],
      sourceVariable: '',
      currentLightVariable: '',
      currentIndexVariable: '',
    }) satisfies ForEachLightLogicNode as LogicNode,
  'indexed-variable': (id) =>
    ({
      id,
      type: 'logic',
      logicType: 'indexed-variable',
      label: 'indexed-variable',
      outputs: [],
      mode: 'set',
      varName: '',
      index: { source: 'literal', value: 0 },
      valueType: 'number',
      value: { source: 'literal', value: 0 },
    }) satisfies IndexedVariableLogicNode as LogicNode,
  'led-changed': (id) =>
    ({
      id,
      type: 'logic',
      logicType: 'led-changed',
      label: 'led-changed',
      outputs: [],
      assignIndex: 'ledIndex',
      assignColor: 'ledColor',
      assignEdge: 'ledEdge',
    }) satisfies LedChangedLogicNode as LogicNode,
}

/**
 * The logic types the palette offers in an editor mode, in palette order. An effect has no
 * cue-only ones.
 */
export function logicTypesFor(editorMode: EditorMode): LogicNode['logicType'][] {
  return NODE_LOGIC_TYPES.filter(
    (logicType) => editorMode === 'cue' || !LOGIC_NODE_META[logicType].cueOnly,
  )
}
