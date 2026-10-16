import { useAtom, useAtomValue } from 'jotai'
import { useState } from 'react'
import {
  yargListenerEnabledAtom,
  rb3eListenerEnabledAtom,
  audioListenerEnabledAtom,
} from '../atoms'
import { setAudioEnabled } from '../ipcApi'
import { createLogger } from '../../../shared/logger'
import { useToast } from '../hooks/useToast'
import { isRunSwitchHeld } from './controls/runSwitchHold'
import { ToggleSwitch } from './controls/ToggleSwitch'
import AudioGameModeToggle from './AudioGameModeToggle'

const log = createLogger('AudioToggle')

interface AudioToggleProps {
  /** Holds the switch off for a reason outside audio. Running audio can still be switched off. */
  notReady?: boolean
  disabled?: boolean
  /** Overrides default wrapper layout (e.g. Audio Preview header row). */
  className?: string
  /** The short status bar switch, without the game mode switch the bar places on its own. */
  statusBar?: boolean
}

const AudioToggle = ({
  notReady = false,
  disabled = false,
  className,
  statusBar = false,
}: AudioToggleProps) => {
  const [isAudioEnabled, setIsAudioEnabled] = useAtom(audioListenerEnabledAtom)
  const isYargEnabled = useAtomValue(yargListenerEnabledAtom)
  const isRb3Enabled = useAtomValue(rb3eListenerEnabledAtom)
  const [isSaving, setIsSaving] = useState(false)
  const { showToast } = useToast()
  // Only one listener runs at a time, so a game listener holds audio off.
  const held = isRunSwitchHeld(isAudioEnabled, notReady || isYargEnabled || isRb3Enabled, disabled)

  const handleToggle = async () => {
    if (isSaving || held) return

    const newState = !isAudioEnabled
    setIsAudioEnabled(newState)

    try {
      setIsSaving(true)
      const result = await setAudioEnabled(newState)
      if (!result.success) {
        log.error('Failed to save audio enabled state:', result.error)
        setIsAudioEnabled(!newState) // Revert on failure
        // Audio has no error channel of its own, so the window whose switch was pressed says why.
        showToast(`Audio: ${result.error}`, 'error', 5000)
      }
    } catch (error) {
      log.error('Failed to save audio enabled state:', error)
      setIsAudioEnabled(!newState) // Revert on failure
    } finally {
      setIsSaving(false)
    }
  }

  const toggle = (
    <ToggleSwitch
      label={statusBar ? 'Audio' : 'Enable Audio'}
      checked={isAudioEnabled}
      onToggle={() => void handleToggle()}
      disabled={held || isSaving}
      compact={statusBar}
      statusBar={statusBar}
    />
  )

  if (statusBar) {
    return <div className={className ?? 'shrink-0'}>{toggle}</div>
  }

  return (
    <div className={className ?? 'mb-4 min-w-[190px] max-w-[220px]'}>
      {toggle}
      {isAudioEnabled && <AudioGameModeToggle disabled={disabled} />}
    </div>
  )
}

export default AudioToggle
