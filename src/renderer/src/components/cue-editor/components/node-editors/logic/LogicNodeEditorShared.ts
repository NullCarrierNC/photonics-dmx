import type {
  LogicNode,
  VariableScope,
} from '../../../../../../../photonics-dmx/cues/types/nodeCueTypes'

/** Shared props for all logic sub-editors. */
export interface LogicEditorCommonProps {
  availableVariables: {
    name: string
    type: string
    scope: VariableScope
    validValues?: string[]
  }[]
  updateNode: (updates: Partial<LogicNode>) => void
}
