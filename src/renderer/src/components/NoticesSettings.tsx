import React, { useCallback, useEffect, useState } from 'react'
import { useAtomValue, useStore } from 'jotai'
import { noticesAtom, noticesLoadAtom } from '../hooks/useNotices'
import { getNotices, setNoticesEnabled } from '../ipcApi'
import { wasRefused } from '../ipc/ipcResult'
import { NotLoadedNote, notLoadedNoteId } from './CueConsistencySettings/fields'
import { createLogger } from '../../../shared/logger'

const log = createLogger('NoticesSettings')

const SAVE_FAILED = 'Could not save the notifications setting.'
const CHECKBOX_ID = 'notices-enabled'

/**
 * The notifications consent. It shows the stored answer only once a snapshot from main has
 * landed, and opening it after a failed read asks main again.
 */
const NoticesSettings: React.FC = () => {
  const { enabled } = useAtomValue(noticesAtom)
  const load = useAtomValue(noticesLoadAtom)
  const store = useStore()
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const loaded = load === 'loaded'

  useEffect(() => {
    if (store.get(noticesLoadAtom) !== 'failed') return
    getNotices().then(
      (snapshot) => {
        // An announcement that landed meanwhile is newer than this answer.
        if (store.get(noticesLoadAtom) === 'loaded') return
        store.set(noticesAtom, snapshot)
        store.set(noticesLoadAtom, 'loaded')
      },
      (error: unknown) => log.error('Failed to read the notices again:', error),
    )
  }, [store])

  const onChange = useCallback(async (next: boolean) => {
    setSaving(true)
    setSaveError(null)
    await setNoticesEnabled(next)
      .then(
        (result) => {
          if (wasRefused(result)) setSaveError(result.error ?? SAVE_FAILED)
        },
        () => setSaveError(SAVE_FAILED),
      )
      .finally(() => setSaving(false))
  }, [])

  return (
    <div className="bg-white dark:bg-gray-800 rounded-lg shadow-md p-6">
      <h2 className="text-xl font-semibold mb-4 border-b pb-2 text-gray-800 dark:text-gray-200 border-gray-200 dark:border-gray-600">
        Notifications
      </h2>
      <p id="notices-description" className="text-sm text-gray-600 dark:text-gray-400 mb-4">
        Photonics checks photonics.rocks for new releases, advisories and news when it starts.
      </p>
      <label className="flex items-center gap-3 cursor-pointer select-none">
        <input
          id={CHECKBOX_ID}
          type="checkbox"
          className="form-checkbox h-5 w-5 text-blue-600 rounded-sm disabled:opacity-50 disabled:cursor-not-allowed"
          checked={loaded && enabled}
          disabled={saving || !loaded}
          onChange={(e) => void onChange(e.target.checked)}
          aria-describedby={
            load === 'failed'
              ? `notices-description ${notLoadedNoteId(CHECKBOX_ID)}`
              : 'notices-description'
          }
        />
        <span className="text-sm font-medium text-gray-800 dark:text-gray-200">
          Check for notifications
        </span>
      </label>
      {load === 'failed' && <NotLoadedNote id={CHECKBOX_ID} />}
      {saveError && (
        <p className="mt-3 text-sm text-red-600 dark:text-red-400" role="alert">
          {saveError}
        </p>
      )}
    </div>
  )
}

export default NoticesSettings
