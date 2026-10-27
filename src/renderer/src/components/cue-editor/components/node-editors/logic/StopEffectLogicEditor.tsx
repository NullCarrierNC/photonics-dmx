import React from 'react'
import type {
  LogicNode,
  StopEffectLogicNode,
} from '../../../../../../../photonics-dmx/cues/types/nodeCueTypes'
import { raiserIdIssue } from '../../../../../../../photonics-dmx/cues/node/cueValueRules'
import KnownValueSelect from '../../shared/KnownValueSelect'
import type { EffectRaiserOption } from '../../../lib/effectRaiserOptions'

export interface StopEffectLogicEditorProps {
  node: StopEffectLogicNode
  /** The effect raisers of the cue being edited. */
  availableRaisers: readonly EffectRaiserOption[]
  updateNode: (updates: Partial<LogicNode>) => void
}

const StopEffectLogicEditor: React.FC<StopEffectLogicEditorProps> = ({
  node,
  availableRaisers,
  updateNode,
}) => {
  return (
    <div className="space-y-2 text-xs">
      <KnownValueSelect
        label="Effect Raiser"
        value={node.raiserId}
        options={availableRaisers}
        onChange={(raiserId) => updateNode({ raiserId } as Partial<StopEffectLogicNode>)}
        placeholder="-- Select Effect Raiser --"
        issue={raiserIdIssue(
          node.raiserId,
          availableRaisers.map((raiser) => raiser.value),
        )}
      />
      <p className="text-[10px] text-gray-500">
        Stops the effect the selected raiser has running, so a persistent raiser runs it no more.
        The step it is on plays out and its end colour stays on those lights until the next action
        on the same layer and lights, which fades from it, or until the cue stops. Execution
        continues immediately to the next node.
      </p>
    </div>
  )
}

export default StopEffectLogicEditor
