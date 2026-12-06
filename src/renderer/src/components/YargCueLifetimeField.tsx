import React from 'react'
import { getYargCueMaxLifetimeMs, setYargCueMaxLifetimeMs } from '../ipcApi'
import { useSecondsSetting } from '../hooks/useSecondsSetting'
import { DraftNumberField } from './controls/DraftField'
import { SaveErrorAlert } from './controls/SaveErrorAlert'
import { NotLoadedNote, notLoadedNoteId } from './CueConsistencySettings/fields'
import {
  YARG_CUE_MAX_LIFETIME_MS_DEFAULT,
  YARG_CUE_MAX_LIFETIME_MS_MAX,
} from '../../../shared/yargCueLifetime'

const FIELD_ID = 'yarg-cue-max-lifetime'

/** How long a YARG lighting cue may hold before the next beat moves it to another group. */
const YargCueLifetimeField: React.FC<{ className: string }> = ({ className }) => {
  const { seconds, isLoading, loadFailed, isSaving, saveError, commit } = useSecondsSetting({
    initialSeconds: YARG_CUE_MAX_LIFETIME_MS_DEFAULT / 1000,
    maxSeconds: YARG_CUE_MAX_LIFETIME_MS_MAX / 1000,
    what: 'the cue max lifetime',
    load: async () => {
      const result = await getYargCueMaxLifetimeMs()
      return result?.success === true ? result.lifetimeMs : undefined
    },
    save: setYargCueMaxLifetimeMs,
    saved: (result) => result.lifetimeMs,
  })

  return (
    <div>
      <label
        htmlFor={FIELD_ID}
        className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
        YARG Cue Max Lifetime
      </label>
      <div className="flex items-center space-x-4">
        <DraftNumberField
          id={FIELD_ID}
          min={0}
          max={YARG_CUE_MAX_LIFETIME_MS_MAX / 1000}
          step={1}
          value={seconds}
          onCommit={(value) => void commit(value)}
          className={className}
          disabled={isLoading || isSaving || loadFailed}
          aria-describedby={loadFailed ? notLoadedNoteId(FIELD_ID) : undefined}
          placeholder="0"
        />
        <span className="text-sm text-gray-600 dark:text-gray-400">seconds (0 = disabled)</span>
      </div>
      {loadFailed && <NotLoadedNote id={FIELD_ID} />}
      <p className="text-xs text-gray-500 dark:text-gray-400 mt-2">
        A cue held this long moves on the next beat to another group that has it and is weighted
        above 0. With Stage Kit Priority on Prefer for tracked, tracked songs keep the Stage Kit
        group. Maximum is 600 seconds (10 minutes).
      </p>
      <SaveErrorAlert message={saveError} />
    </div>
  )
}

export default YargCueLifetimeField
