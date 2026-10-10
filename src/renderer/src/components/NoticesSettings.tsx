import React, { useCallback, useState } from 'react'
import { useAtomValue } from 'jotai'
import { noticesAtom } from '../hooks/useNotices'
import { setNoticesEnabled } from '../ipcApi'
import { wasRefused } from '../ipc/ipcResult'

const SAVE_FAILED = 'Could not save the notifications setting.'

const NoticesSettings: React.FC = () => {
  const { enabled } = useAtomValue(noticesAtom)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)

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
        Photonics checks photonics.rocks for new releases, advisories and news when it starts. Like
        any web request, the check sends the app version, your operating system and your language,
        and nothing about your rig.
      </p>
      <label className="flex items-center gap-3 cursor-pointer select-none">
        <input
          type="checkbox"
          className="form-checkbox h-5 w-5 text-blue-600 rounded-sm"
          checked={enabled}
          disabled={saving}
          onChange={(e) => void onChange(e.target.checked)}
          aria-describedby="notices-description"
        />
        <span className="text-sm font-medium text-gray-800 dark:text-gray-200">
          Check for notifications
        </span>
      </label>
      {saveError && (
        <p className="mt-3 text-sm text-red-600 dark:text-red-400" role="alert">
          {saveError}
        </p>
      )}
    </div>
  )
}

export default NoticesSettings
