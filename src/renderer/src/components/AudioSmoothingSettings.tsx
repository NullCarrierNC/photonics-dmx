import React, { useId } from 'react'
import { useAudioConfigFields } from '../hooks/useAudioConfigFields'
import { useCommitOnRelease } from '../hooks/useCommitOnRelease'
import { DraftNumberField } from './controls/DraftField'
import { SaveErrorAlert } from './controls/SaveErrorAlert'

const AudioSmoothingSettings: React.FC = () => {
  const audio = useAudioConfigFields({ smoothing: { enabled: true, alpha: 0.7 } })
  const { enabled, alpha } = audio.values.smoothing
  const isSaving = audio.isSaving
  const labelId = useId()

  const handleToggle = (): void => {
    void audio.save({ smoothing: { ...audio.values.smoothing, enabled: !enabled } })
  }

  const handleAlphaChange = (newAlpha: number): void => {
    audio.set({ smoothing: { ...audio.values.smoothing, alpha: newAlpha } })
  }

  const handleAlphaSave = (): void => {
    void audio.commit()
  }
  const alphaRelease = useCommitOnRelease(handleAlphaSave)

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <p id={labelId} className="text-sm font-medium text-gray-700 dark:text-gray-300">
            Enable Smoothing
          </p>
          <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
            Reduces flickering by smoothing rapid frequency changes
          </p>
        </div>
        <button
          role="switch"
          aria-checked={enabled}
          aria-labelledby={labelId}
          onClick={handleToggle}
          disabled={isSaving}
          className={`w-12 h-6 rounded-full ${
            enabled ? 'bg-green-500' : 'bg-gray-400'
          } relative focus:outline-hidden focus-visible:ring-2 focus-visible:ring-blue-500 ${
            isSaving ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'
          }`}>
          <div
            className={`w-6 h-6 bg-white rounded-full shadow-md transform transition-transform duration-200 ${
              enabled ? 'translate-x-6' : 'translate-x-0'
            }`}></div>
        </button>
      </div>

      {enabled && (
        <div className="space-y-1">
          <div>
            <label className="text-sm font-medium text-gray-700 dark:text-gray-300">
              Smoothing Factor (Alpha)
            </label>
            <p className="text-xs text-gray-500 dark:text-gray-400">
              Higher values = less smoothing (more responsive), lower values = more smoothing (less
              flicker)
            </p>
          </div>

          <div className="flex items-center space-x-4">
            <input
              type="range"
              min="0.1"
              max="0.95"
              step="0.05"
              value={alpha}
              onChange={(e) => {
                handleAlphaChange(parseFloat(e.target.value))
                alphaRelease.changed()
              }}
              {...alphaRelease.props}
              className="flex-1 h-2 bg-gray-200 dark:bg-gray-700 rounded-lg appearance-none cursor-pointer slider"
              style={{
                background: `linear-gradient(to right, #3b82f6 0%, #3b82f6 ${((alpha - 0.1) / (0.95 - 0.1)) * 100}%, #e5e7eb ${((alpha - 0.1) / (0.95 - 0.1)) * 100}%, #e5e7eb 100%)`,
              }}
            />

            <DraftNumberField
              min={0.1}
              max={0.95}
              step={0.05}
              decimals={2}
              value={alpha}
              onCommit={(value) =>
                void audio.save({ smoothing: { ...audio.values.smoothing, alpha: value } })
              }
              aria-label="Smoothing factor value"
              className="w-16 px-2 py-1 text-sm border border-gray-300 dark:border-gray-600 rounded-sm dark:bg-gray-700 dark:text-white text-center"
            />
          </div>
        </div>
      )}

      {isSaving && <p className="text-xs text-gray-500 dark:text-gray-400">Saving...</p>}
      <SaveErrorAlert message={audio.saveError} />
    </div>
  )
}

export default AudioSmoothingSettings
