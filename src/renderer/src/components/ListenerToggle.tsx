import { useState } from 'react'
import { useAtom, useAtomValue } from 'jotai'
import {
  yargListenerEnabledAtom,
  rb3eListenerEnabledAtom,
  audioListenerEnabledAtom,
} from '../atoms'
import { enableYarg, disableYarg, enableRb3, disableRb3 } from '../ipcApi'
import { wasRefused } from '../ipc/ipcResult'
import { createLogger } from '../../../shared/logger'
import { ToggleSwitch } from './controls/ToggleSwitch'
import { isRunSwitchHeld } from './controls/runSwitchHold'
const log = createLogger('ListenerToggle')

/** What sets one game listener's switch apart from the other's. */
const LISTENERS = {
  yarg: {
    name: 'YARG',
    enabledAtom: yargListenerEnabledAtom,
    otherAtom: rb3eListenerEnabledAtom,
    enable: enableYarg,
    disable: disableYarg,
  },
  rb3: {
    name: 'RB3E',
    enabledAtom: rb3eListenerEnabledAtom,
    otherAtom: yargListenerEnabledAtom,
    enable: enableRb3,
    disable: disableRb3,
  },
} as const

interface ListenerToggleProps {
  listener: keyof typeof LISTENERS
  /**
   * Holds the switch off for a reason outside this listener. A running listener can still be
   * switched off.
   */
  notReady?: boolean
  disabled?: boolean
  /** The short status bar switch. */
  statusBar?: boolean
}

/**
 * The switch for one game listener. Only one listener runs at a time, so a stopped switch is held
 * while the other game listener or audio runs.
 */
const ListenerToggle = ({
  listener,
  notReady = false,
  disabled = false,
  statusBar = false,
}: ListenerToggleProps) => {
  const { name, enabledAtom, otherAtom, enable, disable } = LISTENERS[listener]
  const [isEnabled, setIsEnabled] = useAtom(enabledAtom)
  const isOtherEnabled = useAtomValue(otherAtom)
  const isAudioEnabled = useAtomValue(audioListenerEnabledAtom)
  const [inFlight, setInFlight] = useState(false)
  const held = isRunSwitchHeld(
    isEnabled,
    notReady || isOtherEnabled || isAudioEnabled,
    disabled || inFlight,
  )

  // The switch moves at once and holds until main answers. A refusal puts it back.
  const handleToggle = (): void => {
    const wanted = !isEnabled
    const verb = wanted ? 'start' : 'stop'
    setIsEnabled(wanted)
    setInFlight(true)
    void (wanted ? enable() : disable())
      .then(
        (result) => {
          if (!wasRefused(result)) return
          log.error(`${name} listener refused to ${verb}:`, result.error)
          setIsEnabled(!wanted)
        },
        (error) => {
          log.error(`${name} listener failed to ${verb}:`, error)
          setIsEnabled(!wanted)
        },
      )
      .finally(() => setInFlight(false))
  }

  return (
    <div className={statusBar ? 'shrink-0' : 'mb-4 w-[190px]'}>
      <ToggleSwitch
        label={statusBar ? name : `Enable ${name}`}
        checked={isEnabled}
        onToggle={handleToggle}
        disabled={held}
        compact={statusBar}
        statusBar={statusBar}
      />
    </div>
  )
}

export default ListenerToggle
