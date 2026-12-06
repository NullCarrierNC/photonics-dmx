import React, { useState } from 'react'
import { useAtom, useAtomValue, type PrimitiveAtom } from 'jotai'
import {
  lightingPrefsAtom,
  sendersNotReachingNetworkAtom,
  type LightingPreferences,
} from '../../atoms'
import { disableSender } from '../../ipcApi'
import { applySenderRunState } from '../../ipc/senderSwitch'
import { RoutedRigsHint } from '../RoutedRigsHint'
import { isRunSwitchHeld } from './runSwitchHold'
import { ToggleSwitch } from './ToggleSwitch'
import type { WireSenderId } from '../../../../photonics-dmx/types'
import { NETWORK_SENDER_FAILURE_DISABLE_MS } from '../../../../shared/dmxOutputRefresh'

type OutputConfig = NonNullable<LightingPreferences['dmxOutputConfig']>

export interface SenderToggleProps {
  /** Sender id as the main process knows it. */
  senderId: WireSenderId
  label: string
  /** Toggle state for this sender, so the row reflects what is actually running. */
  runningAtom: PrimitiveAtom<boolean>
  /** The output-config flag that decides whether this sender is offered at all. */
  prefsFlag: keyof OutputConfig
  /** Builds the enable call, which carries whatever configuration this sender needs. */
  enable: () => Promise<unknown> | unknown
  /**
   * Holds the switch off while this sender is not configured well enough to start. A running
   * sender can still be switched off.
   */
  notReady?: boolean
  disabled?: boolean
  compact?: boolean
  /** A compact switch for the status bar, without the routed-rigs hint. */
  statusBar?: boolean
}

/**
 * One output sender's on/off row: the switch, the preference gate that hides senders the user has
 * not turned on, and the hint naming which rigs route to it. A running sender main reports as not
 * reaching the network shows an amber switch, with the reason as its tooltip.
 *
 * Each sender differs only in what it sends to start, which arrives as a callback.
 */
const SenderToggle: React.FC<SenderToggleProps> = ({
  senderId,
  label,
  runningAtom,
  prefsFlag,
  enable,
  notReady = false,
  disabled = false,
  compact = false,
  statusBar = false,
}) => {
  const [isRunning, setIsRunning] = useAtom(runningAtom)
  const [prefs] = useAtom(lightingPrefsAtom)
  const [inFlight, setInFlight] = useState(false)
  const notReachingNetwork = useAtomValue(sendersNotReachingNetworkAtom)[senderId]
  const failing = isRunning && notReachingNetwork !== undefined
  const failingTitle = failing
    ? `Not reaching the network: ${notReachingNetwork}. It keeps sending, and turns off if this ` +
      `lasts ${NETWORK_SENDER_FAILURE_DISABLE_MS / 1000} seconds.`
    : undefined

  const handleToggle = (): void => {
    const wanted = !isRunning
    setInFlight(true)
    void applySenderRunState(senderId, wanted, setIsRunning, () =>
      wanted ? enable() : disableSender({ sender: senderId }),
    ).finally(() => setInFlight(false))
  }

  if (!prefs.dmxOutputConfig?.[prefsFlag]) {
    return null
  }

  const toggle = (
    <ToggleSwitch
      label={label}
      checked={isRunning}
      onToggle={handleToggle}
      disabled={isRunSwitchHeld(isRunning, notReady, disabled || inFlight)}
      compact={compact || statusBar}
      statusBar={statusBar}
      warning={failing}
    />
  )

  if (statusBar) {
    return (
      <div className="shrink-0" title={failingTitle}>
        {toggle}
      </div>
    )
  }

  return (
    <div
      className={compact ? 'flex flex-col gap-1 shrink-0' : 'flex flex-col mb-4 w-[190px]'}
      title={failingTitle}>
      {toggle}
      <RoutedRigsHint senderId={senderId} compact={compact} />
    </div>
  )
}

export default SenderToggle
