import React, { useState, useEffect, useRef } from 'react'
import { useAtom } from 'jotai'
import { lightingPrefsAtom } from '../atoms'
import { persistPrefs } from '../ipc/persistPrefs'
import { DraftNumberField } from './controls/DraftField'
import { useCommitOnRelease } from '../hooks/useCommitOnRelease'
import { DEFAULT_BRIGHTNESS_LEVELS } from '../../../shared/brightnessLevels'

const DEFAULT_BRIGHTNESS = { ...DEFAULT_BRIGHTNESS_LEVELS }

const BrightnessSettings: React.FC = () => {
  const [prefs, setPrefs] = useAtom(lightingPrefsAtom)
  const [localBrightness, setLocalBrightness] = useState(DEFAULT_BRIGHTNESS)
  const [isLoaded, setIsLoaded] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const stored = prefs.brightness
  const prefsLoaded = Object.keys(prefs).length > 0
  // The levels last taken from preferences. Only different stored levels move the sliders, so a
  // drag survives another preference landing or the same levels being read again.
  const synced = useRef<typeof stored>(undefined)

  useEffect(() => {
    if (stored) {
      const last = synced.current
      const same =
        last !== undefined &&
        last.low === stored.low &&
        last.medium === stored.medium &&
        last.high === stored.high &&
        last.max === stored.max
      synced.current = stored
      if (same) return
      // eslint-disable-next-line react-hooks/set-state-in-effect -- sync from async-loaded prefs
      setLocalBrightness(stored)
      setIsLoaded(true)
    } else if (prefsLoaded) {
      // If preferences are loaded but brightness is not set, use defaults
      setIsLoaded(true)
    }
  }, [stored, prefsLoaded])

  // The slider previews as it moves and saves when the user lets go, so one drag is one write
  // rather than one per tick.
  const previewBrightness = (level: keyof typeof localBrightness, value: number): void => {
    setLocalBrightness((prev) => ({ ...prev, [level]: value }))
  }

  /** A refused save shows the stored levels again, or the defaults when none are stored. */
  const showStoredLevels = (): void => {
    setLocalBrightness(synced.current ?? DEFAULT_BRIGHTNESS)
  }

  const handleBrightnessChange = async (level: keyof typeof localBrightness, value: number) => {
    const newBrightness = { ...localBrightness, [level]: value }
    setLocalBrightness(newBrightness)
    setSaveError(null)

    if (await persistPrefs({ brightness: newBrightness }, 'the brightness levels', setSaveError)) {
      setPrefs((prev) => ({
        ...prev,
        brightness: newBrightness,
      }))
    } else {
      showStoredLevels()
    }
  }

  const handleResetToDefaults = async () => {
    setLocalBrightness(DEFAULT_BRIGHTNESS)
    setSaveError(null)

    if (
      await persistPrefs({ brightness: DEFAULT_BRIGHTNESS }, 'the brightness levels', setSaveError)
    ) {
      setPrefs((prev) => ({
        ...prev,
        brightness: DEFAULT_BRIGHTNESS,
      }))
    } else {
      showStoredLevels()
    }
  }

  const brightnessLevels = [
    { key: 'low' as const, label: 'Low', description: 'Dim lighting for more subtle effects' },
    {
      key: 'medium' as const,
      label: 'Medium',
      description: 'Standard brightness level, used by most cues',
    },
    {
      key: 'high' as const,
      label: 'High',
      description:
        'Used for emphasis and cue highlights, or when two medium colours blend on one light',
    },
    { key: 'max' as const, label: 'Maximum', description: 'Only used by strobes' },
  ]

  // One release serves the four sliders, and each names its level on the element.
  const release = useCommitOnRelease((input) => {
    const level = brightnessLevels.find(({ key }) => key === input.dataset.level)?.key
    if (level) void handleBrightnessChange(level, parseInt(input.value))
  })

  // Show loading state if preferences haven't been loaded yet
  if (!isLoaded) {
    return (
      <div className="bg-white dark:bg-gray-800 rounded-lg shadow-md p-6">
        <h2 className="text-xl font-semibold mb-4 border-b pb-2 text-gray-800 dark:text-gray-200 border-gray-200 dark:border-gray-600">
          DMX Brightness Levels
        </h2>
        <div className="flex items-center justify-center py-8">
          <div className="text-gray-500 dark:text-gray-400">Loading brightness settings...</div>
        </div>
      </div>
    )
  }

  return (
    <div className="bg-white dark:bg-gray-800 rounded-lg shadow-md p-6">
      <h2 className="text-xl font-semibold mb-4 border-b pb-2 text-gray-800 dark:text-gray-200 border-gray-200 dark:border-gray-600">
        DMX Brightness Levels
      </h2>

      <p className="text-sm text-gray-600 dark:text-gray-400 mb-6">
        Configure the DMX master dimmer values for different brightness levels. These values control
        how bright the lights appear when using low, medium, high, or maximum brightness settings.
        Most effects will use medium brightness, with high used for highlights. Max is only used by
        strobes. Colour blending can cause combined brightness levels to be higher.
      </p>
      <p className="text-sm text-gray-600 dark:text-gray-400 mb-1">
        If you have powerful lights or a small venue, you may want to decrease the brightness levels
        so it's not quite so intense.
      </p>
      <p className="text-sm text-gray-600 dark:text-gray-400 mb-6">
        Conversely, if you have cheaper/dimmer lights you can increase the brightness (particularly
        of the medium level) to make them brighter.
      </p>

      <div className="space-y-1">
        {brightnessLevels.map(({ key, label, description }) => (
          <div key={key} className="space-y-1">
            <div className="flex items-center justify-between">
              <div>
                <label className="text-sm font-medium text-gray-700 dark:text-gray-300">
                  {label}
                </label>
                <p className="text-xs text-gray-500 dark:text-gray-400">{description}</p>
              </div>
              <div className="flex items-center space-x-2">
                <span className="text-sm text-gray-600 dark:text-gray-400 min-w-12 text-right">
                  {localBrightness[key]}
                </span>
                <span className="text-xs text-gray-500 dark:text-gray-400">/ 255</span>
              </div>
            </div>

            <div className="flex items-center space-x-4">
              <input
                type="range"
                min="0"
                max="255"
                value={localBrightness[key]}
                data-level={key}
                onChange={(e) => {
                  previewBrightness(key, parseInt(e.target.value))
                  release.changed()
                }}
                {...release.props}
                className="flex-1 h-2 bg-gray-200 dark:bg-gray-700 rounded-lg appearance-none cursor-pointer slider"
                style={{
                  background: `linear-gradient(to right, #3b82f6 0%, #3b82f6 ${(localBrightness[key] / 255) * 100}%, #e5e7eb ${(localBrightness[key] / 255) * 100}%, #e5e7eb 100%)`,
                }}
              />

              <DraftNumberField
                min={0}
                max={255}
                value={localBrightness[key]}
                onCommit={(value) => void handleBrightnessChange(key, value)}
                aria-label={`${label} level`}
                className="w-16 px-2 py-1 text-sm border border-gray-300 dark:border-gray-600 rounded-sm dark:bg-gray-700 dark:text-white text-center"
              />
            </div>
          </div>
        ))}
      </div>

      {saveError && (
        <p className="mt-3 text-sm text-red-600 dark:text-red-400" role="alert">
          {saveError}
        </p>
      )}

      <div className="mt-3 pt-4 border-t border-gray-200 dark:border-gray-600">
        <button
          onClick={() => void handleResetToDefaults()}
          className="px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 bg-gray-100 dark:bg-gray-700 border border-gray-300 dark:border-gray-600 rounded-md hover:bg-gray-200 dark:hover:bg-gray-600 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 dark:focus:ring-offset-gray-800">
          Reset to Defaults
        </button>
      </div>
    </div>
  )
}

export default BrightnessSettings
