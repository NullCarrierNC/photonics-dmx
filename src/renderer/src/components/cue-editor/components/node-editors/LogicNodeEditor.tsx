import React from 'react'
import type {
  LogicNode,
  VariableLogicNode,
  MathLogicNode,
  ExpressionLogicNode,
  FrameGateLogicNode,
  TempoLogicNode,
  IndexedVariableLogicNode,
  LedChangedLogicNode,
  ClampLogicNode,
  SelectFromListLogicNode,
  PulseLogicNode,
  ConditionalLogicNode,
  CueDataLogicNode,
  ConfigDataLogicNode,
  LightsFromIndexLogicNode,
  ColorFromIndexLogicNode,
  ArrayLengthLogicNode,
  CreatePairsLogicNode,
  BuildRingLogicNode,
  DebuggerLogicNode,
  DelayLogicNode,
  RandomLogicNode,
  ForEachLightLogicNode,
  StopEffectLogicNode,
} from '../../../../../../photonics-dmx/cues/types/nodeCueTypes'
import type { NodeCueMode } from '../../../../../../photonics-dmx/cues/types/nodeCueTypes'

import VariableLogicEditor from './logic/VariableLogicEditor'
import MathLogicEditor from './logic/MathLogicEditor'
import ExpressionLogicEditor from './logic/ExpressionLogicEditor'
import FrameGateLogicEditor from './logic/FrameGateLogicEditor'
import TempoLogicEditor from './logic/TempoLogicEditor'
import IndexedVariableLogicEditor from './logic/IndexedVariableLogicEditor'
import LedChangedLogicEditor from './logic/LedChangedLogicEditor'
import ClampLogicEditor from './logic/ClampLogicEditor'
import SelectFromListLogicEditor from './logic/SelectFromListLogicEditor'
import PulseLogicEditor from './logic/PulseLogicEditor'
import CueDataLogicEditor from './logic/CueDataLogicEditor'
import ConfigDataLogicEditor from './logic/ConfigDataLogicEditor'
import ConditionalLogicEditor from './logic/ConditionalLogicEditor'
import LightsFromIndexLogicEditor from './logic/LightsFromIndexLogicEditor'
import ColorFromIndexLogicEditor from './logic/ColorFromIndexLogicEditor'
import ArrayReorderLogicEditor from './logic/ArrayReorderLogicEditor'
import ConcatArraysLogicEditor from './logic/ConcatArraysLogicEditor'
import ArrayLengthLogicEditor from './logic/ArrayLengthLogicEditor'
import CreatePairsLogicEditor from './logic/CreatePairsLogicEditor'
import BuildRingLogicEditor from './logic/BuildRingLogicEditor'
import DelayLogicEditor from './logic/DelayLogicEditor'
import RandomLogicEditor from './logic/RandomLogicEditor'
import ForEachLightLogicEditor from './logic/ForEachLightLogicEditor'
import DebuggerLogicEditor from './logic/DebuggerLogicEditor'
import StopEffectLogicEditor from './logic/StopEffectLogicEditor'
import type { EffectRaiserOption } from '../../lib/effectRaiserOptions'

export interface LogicNodeEditorProps {
  node: LogicNode
  activeMode: NodeCueMode
  availableVariables: {
    name: string
    type: string
    scope: 'cue' | 'cue-group'
    validValues?: string[]
  }[]
  /** The effect raisers of the cue being edited, for a Stop Effect node to pick from. */
  availableRaisers?: readonly EffectRaiserOption[]
  updateNode: (updates: Partial<LogicNode>) => void
  onSyncVariableValidValues?: (
    varName: string,
    scope: 'cue' | 'cue-group',
    validValues: string[],
  ) => void
}

const LogicNodeEditor: React.FC<LogicNodeEditorProps> = ({
  node,
  activeMode,
  availableVariables,
  availableRaisers = [],
  updateNode,
  onSyncVariableValidValues,
}) => {
  if (node.logicType === 'variable') {
    return (
      <VariableLogicEditor
        node={node as VariableLogicNode}
        activeMode={activeMode}
        availableVariables={availableVariables}
        updateNode={updateNode}
      />
    )
  }

  if (node.logicType === 'math') {
    return (
      <MathLogicEditor
        node={node as MathLogicNode}
        availableVariables={availableVariables}
        updateNode={updateNode}
      />
    )
  }

  if (node.logicType === 'expression') {
    return (
      <ExpressionLogicEditor
        node={node as ExpressionLogicNode}
        availableVariables={availableVariables}
        updateNode={updateNode}
      />
    )
  }

  if (node.logicType === 'frame-gate') {
    return (
      <FrameGateLogicEditor
        node={node as FrameGateLogicNode}
        availableVariables={availableVariables}
        updateNode={updateNode}
      />
    )
  }

  if (node.logicType === 'tempo') {
    return (
      <TempoLogicEditor
        node={node as TempoLogicNode}
        availableVariables={availableVariables}
        updateNode={updateNode}
      />
    )
  }

  if (node.logicType === 'indexed-variable') {
    return (
      <IndexedVariableLogicEditor
        node={node as IndexedVariableLogicNode}
        availableVariables={availableVariables}
        updateNode={updateNode}
      />
    )
  }

  if (node.logicType === 'led-changed') {
    return (
      <LedChangedLogicEditor
        node={node as LedChangedLogicNode}
        availableVariables={availableVariables}
        updateNode={updateNode}
      />
    )
  }

  if (node.logicType === 'clamp') {
    return (
      <ClampLogicEditor
        node={node as ClampLogicNode}
        availableVariables={availableVariables}
        updateNode={updateNode}
      />
    )
  }

  if (node.logicType === 'select-from-list') {
    return (
      <SelectFromListLogicEditor
        node={node as SelectFromListLogicNode}
        availableVariables={availableVariables}
        updateNode={updateNode}
      />
    )
  }

  if (node.logicType === 'pulse') {
    return (
      <PulseLogicEditor
        node={node as PulseLogicNode}
        availableVariables={availableVariables}
        updateNode={updateNode}
      />
    )
  }

  if (node.logicType === 'cue-data') {
    return (
      <CueDataLogicEditor
        node={node as CueDataLogicNode}
        activeMode={activeMode}
        availableVariables={availableVariables}
        updateNode={updateNode}
        onSyncVariableValidValues={onSyncVariableValidValues}
      />
    )
  }

  if (node.logicType === 'config-data') {
    return (
      <ConfigDataLogicEditor
        node={node as ConfigDataLogicNode}
        availableVariables={availableVariables}
        updateNode={updateNode}
      />
    )
  }

  if (node.logicType === 'lights-from-index') {
    return (
      <LightsFromIndexLogicEditor
        node={node as LightsFromIndexLogicNode}
        availableVariables={availableVariables}
        updateNode={updateNode}
      />
    )
  }

  if (node.logicType === 'color-from-index') {
    return (
      <ColorFromIndexLogicEditor
        node={node as ColorFromIndexLogicNode}
        availableVariables={availableVariables}
        updateNode={updateNode}
      />
    )
  }

  if (
    node.logicType === 'reverse-colors' ||
    node.logicType === 'reverse-lights' ||
    node.logicType === 'shuffle-colors' ||
    node.logicType === 'shuffle-lights'
  ) {
    return (
      <ArrayReorderLogicEditor
        node={node}
        availableVariables={availableVariables}
        updateNode={updateNode}
      />
    )
  }

  if (node.logicType === 'concat-colors' || node.logicType === 'concat-lights') {
    return (
      <ConcatArraysLogicEditor
        node={node}
        availableVariables={availableVariables}
        updateNode={updateNode}
      />
    )
  }

  if (node.logicType === 'conditional') {
    return (
      <ConditionalLogicEditor
        node={node as ConditionalLogicNode}
        availableVariables={availableVariables}
        updateNode={updateNode}
      />
    )
  }

  if (node.logicType === 'array-length') {
    return (
      <ArrayLengthLogicEditor
        node={node as ArrayLengthLogicNode}
        availableVariables={availableVariables}
        updateNode={updateNode}
      />
    )
  }

  if (node.logicType === 'create-pairs') {
    return (
      <CreatePairsLogicEditor
        node={node as CreatePairsLogicNode}
        availableVariables={availableVariables}
        updateNode={updateNode}
      />
    )
  }

  if (node.logicType === 'build-ring') {
    return (
      <BuildRingLogicEditor
        node={node as BuildRingLogicNode}
        availableVariables={availableVariables}
        updateNode={updateNode}
      />
    )
  }

  if (node.logicType === 'delay') {
    return (
      <DelayLogicEditor
        node={node as DelayLogicNode}
        availableVariables={availableVariables}
        updateNode={updateNode}
      />
    )
  }

  if (node.logicType === 'random') {
    return (
      <RandomLogicEditor
        node={node as RandomLogicNode}
        availableVariables={availableVariables}
        updateNode={updateNode}
      />
    )
  }

  if (node.logicType === 'for-each-light') {
    return (
      <ForEachLightLogicEditor
        node={node as ForEachLightLogicNode}
        availableVariables={availableVariables}
        updateNode={updateNode}
      />
    )
  }

  if (node.logicType === 'stop-effect') {
    return (
      <StopEffectLogicEditor
        node={node as StopEffectLogicNode}
        availableRaisers={availableRaisers}
        updateNode={updateNode}
      />
    )
  }

  if (node.logicType === 'debugger') {
    return (
      <DebuggerLogicEditor
        node={node as DebuggerLogicNode}
        availableVariables={availableVariables}
        updateNode={updateNode}
      />
    )
  }

  return <div className="text-xs text-gray-500">Unknown logic node type</div>
}

export default LogicNodeEditor
