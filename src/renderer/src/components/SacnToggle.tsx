import { useAtom } from 'jotai'
import { senderSacnEnabledAtom, sacnConfigAtom } from '../atoms'
import { enableSender } from '../ipcApi'
import SenderToggle from './controls/SenderToggle'

interface SacnToggleProps {
  /**
   * Holds the switch off for a reason outside this sender's own settings. A running sender can
   * still be switched off.
   */
  notReady?: boolean
  disabled?: boolean
  /** Smaller label and switch for inline rows (e.g. calibration wizard). */
  compact?: boolean
  /** The short status bar switch. */
  statusBar?: boolean
}

const SacnToggle = ({
  notReady = false,
  disabled = false,
  compact = false,
  statusBar = false,
}: SacnToggleProps) => {
  const [sacnConfig] = useAtom(sacnConfigAtom)

  return (
    <SenderToggle
      senderId="sacn"
      label={statusBar ? 'sACN' : 'sACN Out'}
      runningAtom={senderSacnEnabledAtom}
      prefsFlag="sacnEnabled"
      notReady={notReady}
      disabled={disabled}
      compact={compact}
      statusBar={statusBar}
      enable={() =>
        enableSender({
          sender: 'sacn',
          universe: sacnConfig.universe,
          networkInterface:
            sacnConfig.networkInterface === '' ? undefined : sacnConfig.networkInterface,
          unicastDestination: sacnConfig.unicastDestination || '',
          useUnicast: sacnConfig.useUnicast || false,
          refreshRateHz: sacnConfig.refreshRateHz,
        })
      }
    />
  )
}

export default SacnToggle
