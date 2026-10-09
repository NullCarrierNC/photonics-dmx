import React, { useState } from 'react'
import { useAtom } from 'jotai'
import { lightingPrefsAtom } from '../atoms'
import { setStageKitPriority } from '../ipcApi'
import { wasRefused } from '../ipc/ipcResult'
import { createLogger } from '../../../shared/logger'

const log = createLogger('StageKitYargPrioritySettings')

const StageKitYargPrioritySettings: React.FC = () => {
  const [prefs, setPrefs] = useAtom(lightingPrefsAtom)
  const [saveError, setSaveError] = useState<string | null>(null)

  // The picker shows what main stored, so a refused priority leaves it on the one still in use.
  const handlePriorityChange = async (priority: 'prefer-for-tracked' | 'random') => {
    setSaveError(null)
    try {
      const result = await setStageKitPriority(priority)
      if (wasRefused(result)) {
        log.error('Refused to save Stage Kit priority:', result.error)
        setSaveError('Could not save the Stage Kit priority.')
        return
      }
    } catch (error) {
      log.error('Failed to save Stage Kit priority:', error)
      setSaveError('Could not save the Stage Kit priority.')
      return
    }

    setPrefs((prev) => ({
      ...prev,
      stageKitPrefs: { yargPriority: priority },
    }))
    log.info(`Stage Kit priority changed to: ${priority}`)
  }

  const priorityOptions = [
    { value: 'prefer-for-tracked', label: 'Prefer for tracked' },
    { value: 'random', label: 'Random' },
  ]

  const getPriorityDescription = (priority: string) => {
    switch (priority) {
      case 'prefer-for-tracked':
        return 'If the song contains a venue track with lighting data default to using the StageKit cues. If YARG is auto-generating missing lighting data, randomly choose from the available cues.'
      case 'random':
        return 'Randomly choose from available cues regardless of whether the song has tracked lighting data.'
      case 'never':
        return 'Never use Stage Kit cues, only use other available lighting options.'
      default:
        return 'Controls when Stage Kit lights are used during YARG gameplay.'
    }
  }

  return (
    <div className="bg-white dark:bg-gray-800 rounded-lg shadow-md p-6">
      <h2 className="text-xl font-semibold mb-4 border-b pb-2 text-gray-800 dark:text-gray-200 border-gray-200 dark:border-gray-600">
        Stage Kit Mode (YARG)
      </h2>

      <div>
        <h3 className="text-lg font-medium mb-3 text-gray-800 dark:text-gray-200">YARG</h3>
        <p className="text-sm text-gray-600 dark:text-gray-400 mb-2">
          Stage Kit mode re-creates the original Rock Band Stage Kit lighting effects mapped to your
          DMX lights. It gives the most authentic RB3 style experience, but doesn't take advantange
          of the full capabilities of DMX lighting and animations.
        </p>
        <p className="text-sm text-gray-600 dark:text-gray-400 mb-2">
          If you select <em>Prefer for Tracked</em> then Photonics will only use the Stage Kit cues
          if the song has tracked lighting data.
        </p>
        <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
          If you select <em>Random</em> then Photonics will randomly choose from the enabled cue
          groups. To maintain a consistent visual experience, Photonics will only change a specific
          cue implementation after the cue consistency window has passed.
        </p>

        <div className="space-y-3">
          <div>
            <label
              htmlFor="stagekit-priority"
              className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
              Stage Kit Priority
            </label>
            <select
              id="stagekit-priority"
              value={prefs.stageKitPrefs?.yargPriority || 'random'}
              onChange={(e) =>
                void handlePriorityChange(e.target.value as 'prefer-for-tracked' | 'random')
              }
              className="border border-gray-300 dark:border-gray-600 rounded-sm px-3 py-2 bg-white dark:bg-gray-700 text-gray-900 dark:text-white focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500">
              {priorityOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-2">
              {getPriorityDescription(prefs.stageKitPrefs?.yargPriority || 'random')}
            </p>
            {saveError && (
              <p className="text-sm text-red-600 dark:text-red-400 mt-2" role="alert">
                {saveError}
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

export default StageKitYargPrioritySettings
