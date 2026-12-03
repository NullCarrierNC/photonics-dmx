import React from 'react'
import type {
  ActionNode,
  NodeEffectType,
  VariableScope,
} from '../../../../../../../photonics-dmx/cues/types/nodeCueTypes'
import ValueSourceEditor from '../../shared/ValueSourceEditor'

const EFFECT_TYPES_WITH_COLOR: NodeEffectType[] = ['set-color']

type ActionColorFieldsProps = {
  node: ActionNode
  availableVariables: { name: string; type: string; scope: VariableScope }[]
  updateNode: (updates: Partial<ActionNode>) => void
}

const ActionColorFields: React.FC<ActionColorFieldsProps> = ({
  node,
  availableVariables,
  updateNode,
}) => {
  if (!EFFECT_TYPES_WITH_COLOR.includes(node.effectType)) return null
  const color = node.color
  if (!color) return null
  return (
    <>
      <ValueSourceEditor
        label="Color"
        value={color.name}
        onChange={(next) =>
          updateNode({
            color: { ...color, name: next },
          })
        }
        expected="string"
        rule="color"
        availableVariables={availableVariables}
      />
      <ValueSourceEditor
        label="Brightness"
        value={color.brightness}
        onChange={(next) =>
          updateNode({
            color: { ...color, brightness: next },
          })
        }
        expected="string"
        rule="brightness"
        availableVariables={availableVariables}
      />
      <ValueSourceEditor
        label="Blend Mode"
        value={color.blendMode}
        onChange={(next) =>
          updateNode({
            color: { ...color, blendMode: next },
          })
        }
        expected="string"
        rule="blend-mode"
        optional
        availableVariables={availableVariables}
      />
      <ValueSourceEditor
        label="Opacity (0.0 - 1.0)"
        value={color.opacity}
        onChange={(next) =>
          updateNode({
            color: { ...color, opacity: next },
          })
        }
        expected="number"
        availableVariables={availableVariables}
      />
    </>
  )
}

export default ActionColorFields
