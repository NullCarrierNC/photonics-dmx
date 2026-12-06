import React, { useId, useState } from 'react'
import { useAtomValue } from 'jotai'
import Modal from '../Modal'
import { noticesAtom } from '../../hooks/useNotices'
import { setNoticesEnabled } from '../../ipcApi'
import { wasRefused } from '../../ipc/ipcResult'

const SAVE_FAILED = 'Could not save the notifications setting.'

/**
 * Asks once whether Photonics may check photonics.rocks for notifications. Main fetches nothing
 * until the answer is saved, and the dialog stays until it is.
 */
const NoticesPermissionDialog: React.FC = () => {
  const { permissionAnswered } = useAtomValue(noticesAtom)
  const [allow, setAllow] = useState(true)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const titleId = useId()
  const descriptionId = useId()

  if (permissionAnswered) return null

  const answer = async (): Promise<void> => {
    setSaving(true)
    setSaveError(null)
    await setNoticesEnabled(allow)
      .then(
        (result) => {
          if (wasRefused(result)) setSaveError(result.error ?? SAVE_FAILED)
        },
        () => setSaveError(SAVE_FAILED),
      )
      .finally(() => setSaving(false))
  }

  return (
    <Modal
      onClose={() => undefined}
      dismissible={false}
      labelledBy={titleId}
      panelClassName="bg-white dark:bg-gray-800 p-6 rounded-lg shadow-xl w-full max-w-md mx-4 space-y-4">
      <h2 id={titleId} className="text-xl font-bold text-gray-900 dark:text-gray-100">
        Notifications
      </h2>
      <p id={descriptionId} className="text-sm text-gray-700 dark:text-gray-300">
        Photonics can check photonics.rocks for new releases, advisories and news when it starts.
        You can change this later in Preferences.
      </p>
      <label className="flex items-center gap-3 cursor-pointer select-none">
        <input
          type="checkbox"
          className="form-checkbox h-5 w-5 text-blue-600 rounded-sm"
          checked={allow}
          disabled={saving}
          onChange={(e) => setAllow(e.target.checked)}
          aria-describedby={descriptionId}
        />
        <span className="text-sm font-medium text-gray-800 dark:text-gray-200">
          Check for notifications
        </span>
      </label>
      {saveError && (
        <p className="text-sm text-red-600 dark:text-red-400" role="alert">
          {saveError}
        </p>
      )}
      <div className="flex justify-end pt-2">
        <button
          type="button"
          onClick={() => void answer()}
          disabled={saving}
          className="px-4 py-2 rounded-sm bg-blue-500 text-white hover:bg-blue-600 disabled:opacity-50">
          OK
        </button>
      </div>
    </Modal>
  )
}

export default NoticesPermissionDialog
