import React from 'react'
import {
  FRAME_GATE_DEFAULT_OPEN_FRACTION,
  type FrameGateLogicNode,
} from '../../../../../../../photonics-dmx/cues/types/nodeCueTypes'
import ValueSourceEditor from '../../shared/ValueSourceEditor'
import type { LogicEditorCommonProps } from './LogicNodeEditorShared'
import VariableSelect from './VariableSelect'

export interface FrameGateLogicEditorProps extends LogicEditorCommonProps {
  node: FrameGateLogicNode
}

/** A gate that fires the `true` port every Nth frame, or once every N ms of wall-clock time, and
 *  the `false` port otherwise. Its count or period restarts each activation. */
const FrameGateLogicEditor: React.FC<FrameGateLogicEditorProps> = ({
  node,
  availableVariables,
  updateNode,
}) => {
  const inMs = node.timeBase === 'ms'
  return (
    <div className="space-y-2 text-xs">
      <label className="flex flex-col font-medium">
        Time base
        <select
          className="mt-1 rounded-sm border px-2 py-1 bg-gray-50 dark:bg-gray-800 dark:border-gray-700"
          value={inMs ? 'ms' : 'frames'}
          onChange={(event) =>
            updateNode(
              event.target.value === 'ms'
                ? { timeBase: 'ms' }
                : { timeBase: undefined, openFraction: undefined, assignOpenMs: undefined },
            )
          }>
          <option value="frames">Frames</option>
          <option value="ms">Milliseconds</option>
        </select>
      </label>
      <ValueSourceEditor
        label={inMs ? 'Period (fire once every N ms)' : 'Divisor (fire every N frames)'}
        value={node.divisor}
        onChange={(next) => updateNode({ divisor: next })}
        expected="number"
        availableVariables={availableVariables}
      />
      {inMs && (
        <>
          <ValueSourceEditor
            label={`Open fraction (share of the period, 0 to 1, default ${FRAME_GATE_DEFAULT_OPEN_FRACTION})`}
            value={node.openFraction}
            onChange={(next) => updateNode({ openFraction: next })}
            expected="number"
            optional
            availableVariables={availableVariables}
          />
          <VariableSelect
            label="Assign Open Span To (optional; ms, for a flash duration)"
            value={node.assignOpenMs ?? ''}
            onChange={(name) => updateNode({ assignOpenMs: name || undefined })}
            variables={availableVariables}
            types={['number']}
            placeholder="-- none --"
          />
        </>
      )}
      <p className="text-[10px] text-gray-500">
        {inMs ? (
          <>
            Routes flow to the <span className="font-semibold">true</span> port once per period, at
            the same rate whatever the frame rate, and the{' '}
            <span className="font-semibold">false</span> port otherwise. The period restarts each
            time the cue activates.
          </>
        ) : (
          <>
            Routes flow to the <span className="font-semibold">true</span> port on every Nth
            evaluation and the <span className="font-semibold">false</span> port otherwise. The
            count resets each time the cue activates.
          </>
        )}
      </p>
    </div>
  )
}

export default FrameGateLogicEditor
