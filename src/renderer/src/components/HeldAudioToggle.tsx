import React from 'react'
import { useAtomValue } from 'jotai'
import AudioToggle from './AudioToggle'
import { audioListenerEnabledAtom } from '../atoms'
import { useIoSwitchHolds } from '../hooks/useIoSwitchHolds'

/** The Enable Audio switch with the footer's holds, and the reason as its tooltip while held. */
const HeldAudioToggle: React.FC<{ className?: string }> = ({ className }) => {
  const isAudioEnabled = useAtomValue(audioListenerEnabledAtom)
  const { lifecycleLocked, inputsNotReady, inputHoldReason } = useIoSwitchHolds()
  // Running audio can still be switched off.
  const heldReason = lifecycleLocked || (inputsNotReady && !isAudioEnabled) ? inputHoldReason : null

  return (
    <span title={heldReason ?? undefined}>
      <AudioToggle className={className} notReady={inputsNotReady} disabled={lifecycleLocked} />
    </span>
  )
}

export default HeldAudioToggle
