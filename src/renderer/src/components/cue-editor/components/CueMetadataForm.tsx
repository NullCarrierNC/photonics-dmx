import React, { useState } from 'react'
import { FaChevronDown, FaChevronRight } from 'react-icons/fa'
import type {
  AudioCueLayerStyle,
  AudioNodeCueDefinition,
  NodeCueMode,
  NodeCueGroupMeta,
  NetNodeCueDefinition,
  YargEffectDefinition,
  AudioEffectDefinition,
  EffectGroupMeta,
} from '../../../../../photonics-dmx/cues/types/nodeCueTypes'
import type { CueType } from '../../../../../photonics-dmx/cues/types/cueTypes'
import { runsOverLook } from '../../../../../photonics-dmx/cues/types/cueTypeCatalog'
import type { EditorMode } from '../lib/types'

type NetLightingCue = Extract<NetNodeCueDefinition, { kind: 'lighting' }>

/**
 * The Cue Style field of a YARG or RB3 lighting cue. A strobe or star power cue always runs over
 * the look.
 */
const NetCueStyleField: React.FC<{
  cue: NetLightingCue
  onChange: (style: NetLightingCue['style']) => void
}> = ({ cue, onChange }) =>
  runsOverLook(cue.cueType) ? (
    <div className="flex flex-col font-medium">
      Cue Style
      <div className="mt-1 rounded-sm border px-2 py-1 bg-gray-100 dark:bg-gray-700 dark:border-gray-600 text-gray-600 dark:text-gray-400">
        Secondary
      </div>
    </div>
  ) : (
    <label className="flex flex-col font-medium">
      Cue Style
      <select
        className="mt-1 rounded-sm border px-2 py-1 bg-gray-50 dark:bg-gray-800 dark:border-gray-700"
        value={cue.style}
        onChange={(event) => onChange(event.target.value as NetLightingCue['style'])}>
        <option value="primary">Primary</option>
        <option value="secondary">Secondary</option>
      </select>
    </label>
  )

type Props = {
  filename: string
  group: NodeCueGroupMeta | EffectGroupMeta | null
  currentCue: NetNodeCueDefinition | AudioNodeCueDefinition | null
  currentEffect?: YargEffectDefinition | AudioEffectDefinition | null
  availableCueTypes: string[]
  usedCueTypes?: Set<string>
  activeMode: NodeCueMode
  editorMode: EditorMode
  onGroupChange: (updates: Partial<NodeCueGroupMeta | EffectGroupMeta>) => void
  onCueMetadataChange: (
    updates: Partial<NetNodeCueDefinition> | Partial<AudioNodeCueDefinition>,
  ) => void
  onEffectMetadataChange?: (
    updates: Partial<YargEffectDefinition> & Partial<AudioEffectDefinition>,
  ) => void
}

const CueMetadataForm: React.FC<Props> = ({
  filename,
  group,
  currentCue,
  currentEffect,
  availableCueTypes,
  usedCueTypes,
  activeMode,
  editorMode,
  onGroupChange,
  onCueMetadataChange,
  onEffectMetadataChange,
}) => {
  const currentCueType =
    currentCue?.kind === 'lighting' && activeMode === 'yarg'
      ? (currentCue as Extract<NetNodeCueDefinition, { kind: 'lighting' }>).cueType
      : undefined
  const filteredCueTypes = availableCueTypes.filter(
    (type) => !usedCueTypes?.has(type) || type === currentCueType,
  )
  const isEffectMode = editorMode === 'effect'
  const itemLabel = isEffectMode ? 'Effect' : 'Cue'
  const currentItem = isEffectMode ? currentEffect : currentCue
  const [isGroupMetadataOpen, setIsGroupMetadataOpen] = useState(true)

  return (
    <div className="p-3 border-b border-gray-200 dark:border-gray-800 space-y-2">
      {/* Group Metadata Accordion */}
      <div className="rounded-lg border border-gray-200 dark:border-gray-700">
        <button
          className="w-full flex items-center justify-between p-2 text-left font-semibold text-sm hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors"
          onClick={() => setIsGroupMetadataOpen(!isGroupMetadataOpen)}>
          <span>Group Metadata</span>
          {isGroupMetadataOpen ? (
            <FaChevronDown className="w-4 h-4 text-gray-500" />
          ) : (
            <FaChevronRight className="w-4 h-4 text-gray-500" />
          )}
        </button>
        {isGroupMetadataOpen && (
          <div className="p-3 border-t border-gray-200 dark:border-gray-700">
            <div className="grid grid-cols-2 gap-3">
              <label className="flex flex-col text-xs font-medium">
                Filename
                <input
                  className="mt-1 rounded-sm border px-2 py-1 bg-gray-100 dark:bg-gray-700 dark:border-gray-600 text-gray-600 dark:text-gray-400 cursor-not-allowed"
                  value={filename}
                  readOnly
                  title="Filename is set when creating the file and cannot be changed"
                />
              </label>
              <label className="flex flex-col text-xs font-medium">
                Group ID
                <input
                  className="mt-1 rounded-sm border px-2 py-1 bg-gray-50 dark:bg-gray-800 dark:border-gray-700"
                  value={group?.id ?? ''}
                  onChange={(event) => onGroupChange({ id: event.target.value })}
                />
              </label>
              <label className="flex flex-col text-xs font-medium">
                Group Name
                <input
                  className="mt-1 rounded-sm border px-2 py-1 bg-gray-50 dark:bg-gray-800 dark:border-gray-700"
                  value={group?.name ?? ''}
                  onChange={(event) => onGroupChange({ name: event.target.value })}
                />
              </label>
              <label className="flex flex-col text-xs font-medium">
                Group Description
                <input
                  className="mt-1 rounded-sm border px-2 py-1 bg-gray-50 dark:bg-gray-800 dark:border-gray-700"
                  value={group?.description ?? ''}
                  onChange={(event) => onGroupChange({ description: event.target.value })}
                />
              </label>
            </div>
          </div>
        )}
      </div>

      {currentItem && (
        <div className="grid grid-cols-2 gap-3 text-xs">
          <label className="flex flex-col font-medium">
            {itemLabel} Name
            <input
              className="mt-1 rounded-sm border px-2 py-1 bg-gray-50 dark:bg-gray-800 dark:border-gray-700"
              value={currentItem.name}
              onChange={(event) => {
                if (isEffectMode && onEffectMetadataChange) {
                  onEffectMetadataChange({ name: event.target.value })
                } else {
                  onCueMetadataChange({ name: event.target.value })
                }
              }}
            />
          </label>
          <label className="flex flex-col font-medium">
            {itemLabel} Description
            <input
              className="mt-1 rounded-sm border px-2 py-1 bg-gray-50 dark:bg-gray-800 dark:border-gray-700"
              value={currentItem.description ?? ''}
              onChange={(event) => {
                if (isEffectMode && onEffectMetadataChange) {
                  onEffectMetadataChange({ description: event.target.value })
                } else {
                  onCueMetadataChange({ description: event.target.value })
                }
              }}
            />
          </label>
          {!isEffectMode && activeMode === 'yarg' && currentCue?.kind === 'lighting' && (
            <>
              <label className="flex flex-col font-medium">
                Game Event Trigger
                <select
                  className="mt-1 rounded-sm border px-2 py-1 bg-gray-50 dark:bg-gray-800 dark:border-gray-700"
                  value={
                    (currentCue as Extract<NetNodeCueDefinition, { kind: 'lighting' }>).cueType
                  }
                  onChange={(event) => {
                    const cueType = event.target.value as CueType
                    onCueMetadataChange(
                      runsOverLook(cueType) ? { cueType, style: 'secondary' } : { cueType },
                    )
                  }}>
                  {filteredCueTypes.map((type) => (
                    <option key={type} value={type}>
                      {type}
                    </option>
                  ))}
                </select>
              </label>
              <NetCueStyleField
                cue={currentCue as NetLightingCue}
                onChange={(style) => onCueMetadataChange({ style })}
              />
            </>
          )}
          {!isEffectMode && activeMode === 'rb3' && currentCue?.kind === 'lighting' && (
            <>
              {/* rb3 authors the single fixed always-active gameplay cue; the trigger is not
                  author-chosen, so it is shown as a static indicator instead of a selector. */}
              <div className="flex flex-col font-medium">
                Game Event Trigger
                <div className="mt-1 rounded-sm border px-2 py-1 bg-gray-100 dark:bg-gray-700 dark:border-gray-600 text-gray-600 dark:text-gray-400">
                  RB3 (gameplay)
                </div>
              </div>
              <NetCueStyleField
                cue={currentCue as NetLightingCue}
                onChange={(style) => onCueMetadataChange({ style })}
              />
            </>
          )}
          {!isEffectMode && activeMode === 'audio' && currentCue?.kind === 'lighting' && (
            <>
              <label className="flex flex-col font-medium">
                Cue Identifier
                <input
                  className="mt-1 rounded-sm border px-2 py-1 bg-gray-50 dark:bg-gray-800 dark:border-gray-700"
                  value={
                    (currentCue as Extract<AudioNodeCueDefinition, { kind: 'lighting' }>).cueTypeId
                  }
                  onChange={(event) => onCueMetadataChange({ cueTypeId: event.target.value })}
                />
              </label>
              <label className="flex flex-col font-medium">
                Cue Style
                <select
                  className="mt-1 rounded-sm border px-2 py-1 bg-gray-50 dark:bg-gray-800 dark:border-gray-700"
                  value={
                    (currentCue as Extract<AudioNodeCueDefinition, { kind: 'lighting' }>).style ??
                    'primary'
                  }
                  onChange={(event) =>
                    onCueMetadataChange({ style: event.target.value as AudioCueLayerStyle })
                  }>
                  <option value="primary">Primary</option>
                  <option value="secondary">Secondary</option>
                  <option value="strobe">Strobe</option>
                </select>
              </label>
            </>
          )}
        </div>
      )}
    </div>
  )
}

export default CueMetadataForm
