import React from 'react'
import SacnToggle from './SacnToggle'
import ArtNetToggle from './ArtNetToggle'
import EnttecProToggle from './EnttecProToggle'
import OpenDmxToggle from './OpenDmxToggle'
import { useIoSwitchHolds } from '../hooks/useIoSwitchHolds'

/** The four DMX output switches, held while the controllers are busy or no light is configured. */
const DmxOutputToggles: React.FC<{ compact?: boolean }> = ({ compact = false }) => {
  const { lifecycleLocked, lightsNotConfigured } = useIoSwitchHolds()
  const holds = { notReady: lightsNotConfigured, disabled: lifecycleLocked, compact }

  return (
    <>
      <SacnToggle {...holds} />
      <ArtNetToggle {...holds} />
      <EnttecProToggle {...holds} />
      <OpenDmxToggle {...holds} />
    </>
  )
}

export default DmxOutputToggles
