import React from 'react'
import { getYargFallbackCueTimeMs, setYargFallbackCueTimeMs } from '../ipcApi'
import { useSecondsSetting } from '../hooks/useSecondsSetting'
import { DraftNumberField } from './controls/DraftField'
import { SaveErrorAlert } from './controls/SaveErrorAlert'
import { NotLoadedNote, notLoadedNoteId } from './CueConsistencySettings/fields'

const MIN_SECONDS = 0
const MAX_SECONDS = 600
const FIELD_ID = 'yarg-fallback-time'

/**
 * Fallback Time (seconds) preference: when a YARG song is playing and no new lighting cue has
 * arrived for this long, an auto Fallback cue is triggered (and re-triggered each window). 0
 * disables the feature. Stored as milliseconds; displayed in seconds.
 */
const YargFallbackSettings: React.FC = () => {
  const { seconds, isLoading, loadFailed, isSaving, saveError, commit } = useSecondsSetting({
    initialSeconds: 20,
    maxSeconds: MAX_SECONDS,
    what: 'the fallback time',
    load: async () => {
      const result = await getYargFallbackCueTimeMs()
      return result?.success === true ? result.fallbackMs : undefined
    },
    save: setYargFallbackCueTimeMs,
    saved: (result) => result.fallbackMs,
  })

  return (
    <div className="bg-white dark:bg-gray-800 rounded-lg shadow-md p-6">
      <h2 className="text-xl font-semibold mb-4 border-b pb-2 text-gray-800 dark:text-gray-200 border-gray-200 dark:border-gray-600">
        YARG Fallback Cue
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
          htmlFor={FIELD_ID}
          className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
          Fallback Time
        </label>
        <div className="flex items-center space-x-4">
          <DraftNumberField
            id={FIELD_ID}
            min={MIN_SECONDS}
            max={MAX_SECONDS}
            step={1}
            value={seconds}
            onCommit={(value) => void commit(value)}
            disabled={isLoading || isSaving || loadFailed}
            aria-describedby={loadFailed ? notLoadedNoteId(FIELD_ID) : undefined}
            className="w-28 border border-gray-300 dark:border-gray-600 rounded-sm px-3 py-2 bg-white dark:bg-gray-700 text-gray-900 dark:text-white focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 disabled:opacity-50"
            placeholder="20"
          />
          <span className="text-sm text-gray-600 dark:text-gray-400">seconds (0 = disabled)</span>
        </div>
        {loadFailed && <NotLoadedNote id={FIELD_ID} />}
      </div>
      <SaveErrorAlert message={saveError} />
    </div>
  )
}

export default YargFallbackSettings
