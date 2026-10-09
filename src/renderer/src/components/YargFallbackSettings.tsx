import React, { useCallback, useEffect, useState } from 'react'
import { getYargFallbackCueTimeMs, setYargFallbackCueTimeMs } from '../ipcApi'
import { createLogger } from '../../../shared/logger'
import { persistSetting } from '../ipc/persistPrefs'
import { DraftNumberField } from './controls/DraftField'
import { SaveErrorAlert } from './controls/SaveErrorAlert'

const log = createLogger('YargFallbackSettings')

const MIN_SECONDS = 0
const MAX_SECONDS = 600

/**
 * Fallback Time (seconds) preference: when a YARG song is playing and no new lighting cue has
 * arrived for this long, an auto Fallback cue is triggered (and re-triggered each window). 0
 * disables the feature. Stored as milliseconds; displayed in seconds.
 */
const YargFallbackSettings: React.FC = () => {
  const [seconds, setSeconds] = useState(20)
  const [isLoading, setIsLoading] = useState(true)
  const [isSaving, setIsSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  useEffect(() => {
    const load = async () => {
      try {
        const result = await getYargFallbackCueTimeMs()
        if (result?.success === true && typeof result.fallbackMs === 'number') {
          setSeconds(Math.round(result.fallbackMs / 1000))
        }
      } catch (error) {
        log.error('Failed to load YARG fallback time:', error)
      } finally {
        setIsLoading(false)
      }
    }
    void load()
  }, [])

  const handleChange = useCallback(
    async (value: number) => {
      if (isSaving) return
      const clampedSeconds = Math.max(MIN_SECONDS, Math.min(MAX_SECONDS, Math.round(value)))
      const previous = seconds
      setSeconds(clampedSeconds)
      setSaveError(null)
      setIsSaving(true)
      const saved = await persistSetting(
        () => setYargFallbackCueTimeMs(clampedSeconds * 1000),
        'the fallback time',
        setSaveError,
      )
      if (saved === null) {
        setSeconds(previous)
      } else if (typeof saved.fallbackMs === 'number') {
        setSeconds(Math.round(saved.fallbackMs / 1000))
      }
      setIsSaving(false)
    },
    [isSaving, seconds],
  )

  return (
    <div className="bg-white dark:bg-gray-800 rounded-lg shadow-md p-6">
      <h2 className="text-xl font-semibold mb-4 border-b pb-2 text-gray-800 dark:text-gray-200 border-gray-200 dark:border-gray-600">
        Fallback Cue (YARG)
      </h2>

      <p className="text-sm text-gray-600 dark:text-gray-400 mb-2">
        If a song has a venue track that is just blackout cues, etc., YARG won't autogenerate a show
        or send any cues, causing the lights to turn off for the duration of the song. To prevent
        this, you can set a Fallback Time here. If Photonics hasn't received a new cue within the
        Fallback Time, it will trigger a fallback cue.{' '}
      </p>
      <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
        Set to <strong>0</strong> to disable. Increase if you notice the fallback triggering during
        portions of the song where blackout is legitimately expected. Recommended to set it to at
        least 10 seconds. Decrease to switch to fallback more quickly.
      </p>

      <div>
        <label
          htmlFor="yarg-fallback-time"
          className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
          Fallback Time
        </label>
        <div className="flex items-center space-x-4">
          <DraftNumberField
            id="yarg-fallback-time"
            min={MIN_SECONDS}
            max={MAX_SECONDS}
            step={1}
            value={seconds}
            onCommit={(value) => void handleChange(value)}
            disabled={isLoading || isSaving}
            className="w-28 border border-gray-300 dark:border-gray-600 rounded-sm px-3 py-2 bg-white dark:bg-gray-700 text-gray-900 dark:text-white focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 disabled:opacity-50"
            placeholder="20"
          />
          <span className="text-sm text-gray-600 dark:text-gray-400">seconds (0 = disabled)</span>
        </div>
      </div>
      <SaveErrorAlert message={saveError} />
    </div>
  )
}

export default YargFallbackSettings
