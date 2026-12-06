import { useState } from 'react'
import { onPush, useMainState } from '../hooks/useMainState'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import { getAudioGameMode, setAudioGameMode } from '../ipcApi'
import { createLogger } from '../../../shared/logger'

const log = createLogger('AudioGameModeToggle')

interface AudioGameModeToggleProps {
  disabled?: boolean
  /** The short status bar switch. */
  statusBar?: boolean
}

/**
 * The Manual / Game switch for audio-reactive cues. Its host shows it only while audio runs, so it
 * reads the mode when it mounts and follows updates from any window after that.
 */
const AudioGameModeToggle = ({ disabled = false, statusBar = false }: AudioGameModeToggleProps) => {
  const [enabled, setEnabled] = useState(false)
  const [saving, setSaving] = useState(false)

  useMainState({
    read: getAudioGameMode,
    apply: (gm) => setEnabled(gm.enabled),
    failed: (error, newest) => {
      log.error('Failed to read the audio game mode:', error)
      if (newest) setEnabled(false)
    },
    pushes: [
      onPush(RENDERER_RECEIVE.AUDIO_GAME_MODE_UPDATE, (payload) => setEnabled(payload.enabled)),
    ],
  })

  const handleSwitch = async () => {
    if (saving || disabled) return
    const next = !enabled
    setEnabled(next)
    try {
      setSaving(true)
      const result = await setAudioGameMode({ enabled: next })
      if (!result.success) {
        setEnabled(!next)
        log.error('Failed to set audio game mode:', result.error)
      } else {
        setEnabled(result.config.enabled)
      }
    } catch (error) {
      log.error('Failed to set audio game mode:', error)
      setEnabled(!next)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className={
        statusBar
          ? 'flex flex-row-reverse items-center justify-end gap-2 shrink-0'
          : 'mt-2 flex items-center justify-between gap-2'
      }>
      <span
        className={
          statusBar
            ? `text-sm font-medium ${disabled ? 'text-gray-500' : 'text-gray-100'}`
            : 'text-xs text-gray-600 dark:text-gray-400 shrink-0'
        }>
        {statusBar ? 'Game Mode' : 'Manual / Game'}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={enabled}
        aria-label="Game mode"
        onClick={() => void handleSwitch()}
        disabled={disabled || saving}
        title={enabled ? 'Game: cues cycle automatically' : 'Manual: pick a cue'}
        className={`w-9 h-5 rounded-full shrink-0 ${
          enabled ? 'bg-blue-500' : 'bg-gray-400 dark:bg-gray-500'
        } relative focus:outline-hidden focus-visible:ring-2 focus-visible:ring-blue-500 ${
          disabled || saving ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'
        }`}>
        <div
          className={`w-5 h-5 bg-white rounded-full shadow-sm transform transition-transform duration-200 ${
            enabled ? 'translate-x-4' : 'translate-x-0'
          }`}></div>
      </button>
    </div>
  )
}

export default AudioGameModeToggle
