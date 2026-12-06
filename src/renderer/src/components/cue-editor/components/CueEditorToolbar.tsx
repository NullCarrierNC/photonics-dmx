import React from 'react'
import type { NodeCueKind } from '../../../../../photonics-dmx/cues/types/nodeCueTypes'

type CueEditorToolbarProps = {
  cuePlatform: 'yarg' | 'audio' | 'rb3'
  cueKind: NodeCueKind
  isEffectMode: boolean
  onCuePlatformChange: (platform: 'yarg' | 'audio' | 'rb3') => void
  onCueKindChange: (kind: NodeCueKind) => void
  onEffectToggle: (isEffect: boolean) => void
  onNewFile: () => void
  onSave: () => void
  onImport: () => void
  onExport: () => void
  onDelete: () => void
  canSave: boolean
  hasFile: boolean
  /** Holds Save and Delete while a save or delete of the file is in flight. */
  writing: boolean
  newFileLabel: string
  importLabel: string
  exportLabel: string
  deleteLabel: string
}

const primaryButton = 'px-3 py-1 text-xs rounded-sm bg-blue-600 text-white hover:bg-blue-500'
const secondaryButton =
  'px-3 py-1 text-xs rounded-sm bg-gray-200 dark:bg-gray-800 dark:text-gray-100 hover:bg-gray-300 dark:hover:bg-gray-700'
const dangerButton = 'px-3 py-1 text-xs rounded-sm bg-red-600 text-white hover:bg-red-500'

const segmentActive =
  'px-3 py-1 text-xs border border-gray-300 dark:border-gray-600 bg-blue-50 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300 font-medium'
const segmentInactive =
  'px-3 py-1 text-xs border border-l-0 border-gray-300 dark:border-gray-600 bg-gray-50 dark:bg-gray-800 text-gray-600 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700'
const segmentLeft = 'rounded-l'
const segmentRight = 'rounded-r'

const CueEditorToolbar: React.FC<CueEditorToolbarProps> = ({
  cuePlatform,
  cueKind,
  isEffectMode,
  onCuePlatformChange,
  onCueKindChange,
  onEffectToggle,
  onNewFile,
  onSave,
  onImport,
  onExport,
  onDelete,
  canSave,
  hasFile,
  writing,
  newFileLabel,
  importLabel,
  exportLabel,
  deleteLabel,
}) => {
  // rb3 lighting is the single fixed CueType.RB3 cue, and rb3 motion is its own cue library, so
  // both kinds are authored here. rb3 cues reference YARG effects, so the Cues/Effects toggle
  // stays available, and switching to Effects edits those effects under the YARG platform.
  const showCueEffectsToggle = cueKind === 'lighting' || isEffectMode

  return (
    <div className="relative flex justify-between items-center gap-4 flex-wrap">
      <span className="absolute left-1/2 -translate-x-1/2 text-sm font-semibold text-gray-700 dark:text-gray-200 pointer-events-none select-none">
        {isEffectMode ? 'Effect Editor' : 'Cue Editor'}
      </span>
      <div className="flex items-center gap-4 flex-wrap">
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-4">
            <div className={`flex ${isEffectMode ? 'w-56' : 'w-72'} shrink-0`}>
              <button
                type="button"
                className={`min-w-0 flex-1 ${cuePlatform === 'yarg' ? segmentActive : segmentInactive} ${segmentLeft}`}
                onClick={() => onCuePlatformChange('yarg')}>
                YARG
              </button>
              <button
                type="button"
                className={`min-w-0 flex-1 ${cuePlatform === 'audio' ? segmentActive : segmentInactive} ${isEffectMode ? segmentRight : 'border-l-0'}`}
                onClick={() => onCuePlatformChange('audio')}>
                Audio
              </button>
              {/* rb3 has no effects, so the RB3 platform is offered only in cue mode. */}
              {!isEffectMode && (
                <button
                  type="button"
                  className={`min-w-0 flex-1 ${cuePlatform === 'rb3' ? segmentActive : segmentInactive} border-l-0 ${segmentRight}`}
                  onClick={() => onCuePlatformChange('rb3')}>
                  RB3
                </button>
              )}
            </div>
            {showCueEffectsToggle && (
              <div className="flex items-center gap-2">
                <span
                  className={`text-xs font-medium ${!isEffectMode ? 'text-gray-900 dark:text-gray-100' : 'text-gray-500 dark:text-gray-400'}`}>
                  Cues
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={isEffectMode}
                  onClick={() => onEffectToggle(!isEffectMode)}
                  className={`relative inline-flex h-5 w-9 shrink-0 rounded-full border-2 border-transparent transition-colors focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 dark:focus:ring-offset-gray-900 ${
                    isEffectMode ? 'bg-blue-600' : 'bg-gray-200 dark:bg-gray-600'
                  }`}>
                  <span
                    className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow-sm ring-0 transition-transform ${
                      isEffectMode ? 'translate-x-4' : 'translate-x-0.5'
                    }`}
                  />
                </button>
                <span
                  className={`text-xs font-medium ${isEffectMode ? 'text-gray-900 dark:text-gray-100' : 'text-gray-500 dark:text-gray-400'}`}>
                  Effects
                </span>
              </div>
            )}
          </div>
          {!isEffectMode && (
            <div className="flex w-56 shrink-0">
              <button
                type="button"
                className={`min-w-0 flex-1 ${cueKind === 'lighting' ? segmentActive : segmentInactive} ${segmentLeft}`}
                onClick={() => onCueKindChange('lighting')}>
                Lighting
              </button>
              <button
                type="button"
                className={`min-w-0 flex-1 ${cueKind === 'motion' ? segmentActive : segmentInactive} border-l-0 ${segmentRight}`}
                onClick={() => onCueKindChange('motion')}>
                Motion
              </button>
            </div>
          )}
        </div>
      </div>
      <div className="flex gap-2">
        <button
          className={`${primaryButton} ${!canSave || writing ? 'opacity-50 cursor-not-allowed' : ''}`}
          onClick={onSave}
          disabled={!canSave || writing}>
          Save
        </button>
        <button className={secondaryButton} onClick={onNewFile}>
          {newFileLabel}
        </button>
        <button className={secondaryButton} onClick={onImport}>
          {importLabel}
        </button>
        <button
          className={`${secondaryButton} ${!hasFile ? 'opacity-50 cursor-not-allowed' : ''}`}
          onClick={onExport}
          disabled={!hasFile}>
          {exportLabel}
        </button>
        <button
          className={`${dangerButton} ${!hasFile || writing ? 'opacity-50 cursor-not-allowed' : ''}`}
          onClick={onDelete}
          disabled={!hasFile || writing}>
          {deleteLabel}
        </button>
      </div>
    </div>
  )
}

export default CueEditorToolbar
