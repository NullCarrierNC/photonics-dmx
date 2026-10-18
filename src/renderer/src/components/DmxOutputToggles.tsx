import React from 'react'
import { useAtomValue } from 'jotai'
import SacnToggle from './SacnToggle'
import ArtNetToggle from './ArtNetToggle'
import EnttecProToggle from './EnttecProToggle'
import OpenDmxToggle from './OpenDmxToggle'
import {
  lightingPrefsAtom,
  senderArtNetEnabledAtom,
  senderEnttecProEnabledAtom,
  senderOpenDmxEnabledAtom,
  senderSacnEnabledAtom,
} from '../atoms'
import { useIoSwitchHolds } from '../hooks/useIoSwitchHolds'

/**
 * The DMX output switches turned on in Preferences, held while the controllers are busy or no
 * light is configured, with the reason as the tooltip of a held switch.
 */
const DmxOutputToggles: React.FC<{ compact?: boolean }> = ({ compact = false }) => {
  const { lifecycleLocked, lightsNotConfigured, outputTitle } = useIoSwitchHolds()
  const outputs = useAtomValue(lightingPrefsAtom).dmxOutputConfig
  const sacnRunning = useAtomValue(senderSacnEnabledAtom)
  const artNetRunning = useAtomValue(senderArtNetEnabledAtom)
  const enttecProRunning = useAtomValue(senderEnttecProEnabledAtom)
  const openDmxRunning = useAtomValue(senderOpenDmxEnabledAtom)
  const holds = { notReady: lightsNotConfigured, disabled: lifecycleLocked, compact }

  return (
    <>
      {outputs?.sacnEnabled && (
        <span title={outputTitle(sacnRunning)}>
          <SacnToggle {...holds} />
        </span>
      )}
      {outputs?.artNetEnabled && (
        <span title={outputTitle(artNetRunning)}>
          <ArtNetToggle {...holds} />
        </span>
      )}
      {outputs?.enttecProEnabled && (
        <span title={outputTitle(enttecProRunning)}>
          <EnttecProToggle {...holds} />
        </span>
      )}
      {outputs?.openDmxEnabled && (
        <span title={outputTitle(openDmxRunning)}>
          <OpenDmxToggle {...holds} />
        </span>
      )}
    </>
  )
}

export default DmxOutputToggles
