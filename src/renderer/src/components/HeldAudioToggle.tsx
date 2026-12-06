import React from 'react'
import AudioToggle from './AudioToggle'
import { useIoSwitchHolds } from '../hooks/useIoSwitchHolds'

/** The Enable Audio switch with the footer's holds, and the reason as its tooltip while held. */
const HeldAudioToggle: React.FC<{ className?: string }> = ({ className }) => {
  const { lifecycleLocked, inputsNotReady, inputTitle } = useIoSwitchHolds()

  return (
    <span title={inputTitle('audio')}>
      <AudioToggle className={className} notReady={inputsNotReady} disabled={lifecycleLocked} />
    </span>
  )
}

export default HeldAudioToggle
