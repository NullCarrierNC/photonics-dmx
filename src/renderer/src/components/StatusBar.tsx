import React from 'react'
import { useAtomValue } from 'jotai'
import {
  yargListenerEnabledAtom,
  rb3eListenerEnabledAtom,
  audioListenerEnabledAtom,
  lightingPrefsAtom,
  senderSacnEnabledAtom,
  senderArtNetEnabledAtom,
  senderEnttecProEnabledAtom,
  senderOpenDmxEnabledAtom,
} from '../atoms'
import { useIoSwitchHolds } from '../hooks/useIoSwitchHolds'
import ListenerToggle from './ListenerToggle'
import AudioToggle from './AudioToggle'
import AudioGameModeToggle from './AudioGameModeToggle'
import SacnToggle from './SacnToggle'
import ArtNetToggle from './ArtNetToggle'
import EnttecProToggle from './EnttecProToggle'
import OpenDmxToggle from './OpenDmxToggle'

/**
 * Why a stopped input switch is held: the shared reason first, then the input already running,
 * since only one runs at a time.
 */
function inputHoldReason(
  running: boolean,
  sharedHoldReason: string | null,
  lifecycleLocked: boolean,
  runningOther: string | null,
): string | undefined {
  if (lifecycleLocked) return sharedHoldReason ?? undefined
  if (running) return undefined
  if (sharedHoldReason) return sharedHoldReason
  if (runningOther) return `Only one input runs at a time. Turn off ${runningOther} first.`
  return undefined
}

/** The input and DMX output switches, along the bottom of the main window. */
const StatusBar: React.FC = () => {
  const isYargEnabled = useAtomValue(yargListenerEnabledAtom)
  const isRb3Enabled = useAtomValue(rb3eListenerEnabledAtom)
  const isAudioEnabled = useAtomValue(audioListenerEnabledAtom)
  const isSacnEnabled = useAtomValue(senderSacnEnabledAtom)
  const isArtNetEnabled = useAtomValue(senderArtNetEnabledAtom)
  const isEnttecProEnabled = useAtomValue(senderEnttecProEnabledAtom)
  const isOpenDmxEnabled = useAtomValue(senderOpenDmxEnabledAtom)
  const prefs = useAtomValue(lightingPrefsAtom)
  const { lifecycleLocked, lightsNotConfigured, sharedHoldReason } = useIoSwitchHolds()
  // Audio lives in Advanced Mode, but running audio holds the game listeners, so its switch stays
  // while it runs.
  const showAudioToggle = (prefs.advancedModeEnabled ?? false) || isAudioEnabled
  // Outputs off in Preferences get no switch here.
  const outputs = prefs.dmxOutputConfig
  const anyOutputOffered =
    outputs?.sacnEnabled ||
    outputs?.artNetEnabled ||
    outputs?.enttecProEnabled ||
    outputs?.openDmxEnabled

  const runningInput = (except: 'yarg' | 'rb3' | 'audio'): string | null => {
    if (except !== 'yarg' && isYargEnabled) return 'YARG'
    if (except !== 'rb3' && isRb3Enabled) return 'RB3E'
    if (except !== 'audio' && isAudioEnabled) return 'Audio'
    return null
  }
  const inputTitle = (running: boolean, input: 'yarg' | 'rb3' | 'audio') =>
    inputHoldReason(running, sharedHoldReason, lifecycleLocked, runningInput(input))
  const outputTitle = (running: boolean) =>
    lifecycleLocked || (lightsNotConfigured && !running) ? sharedHoldReason ?? undefined : undefined

  return (
    <div className="bg-gray-800 text-white px-4 py-2 flex flex-wrap items-center gap-x-8 gap-y-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2" role="group" aria-label="Mode">
        <span className="text-xs text-gray-400">Mode:</span>
        <span title={inputTitle(isYargEnabled, 'yarg')}>
          <ListenerToggle
            listener="yarg"
            notReady={lightsNotConfigured}
            disabled={lifecycleLocked}
            statusBar
          />
        </span>
        <span title={inputTitle(isRb3Enabled, 'rb3')}>
          <ListenerToggle
            listener="rb3"
            notReady={lightsNotConfigured}
            disabled={lifecycleLocked}
            statusBar
          />
        </span>
        {showAudioToggle && (
          <span title={inputTitle(isAudioEnabled, 'audio')}>
            <AudioToggle notReady={lightsNotConfigured} disabled={lifecycleLocked} statusBar />
          </span>
        )}
        {isAudioEnabled && <AudioGameModeToggle disabled={lifecycleLocked} statusBar />}
      </div>

      <div
        className="flex flex-wrap items-center gap-x-4 gap-y-2"
        role="group"
        aria-label="DMX Out">
        <span className="text-xs text-gray-400">DMX Out:</span>
        {outputs?.sacnEnabled && (
          <span title={outputTitle(isSacnEnabled)}>
            <SacnToggle notReady={lightsNotConfigured} disabled={lifecycleLocked} statusBar />
          </span>
        )}
        {outputs?.artNetEnabled && (
          <span title={outputTitle(isArtNetEnabled)}>
            <ArtNetToggle notReady={lightsNotConfigured} disabled={lifecycleLocked} statusBar />
          </span>
        )}
        {outputs?.enttecProEnabled && (
          <span title={outputTitle(isEnttecProEnabled)}>
            <EnttecProToggle notReady={lightsNotConfigured} disabled={lifecycleLocked} statusBar />
          </span>
        )}
        {outputs?.openDmxEnabled && (
          <span title={outputTitle(isOpenDmxEnabled)}>
            <OpenDmxToggle notReady={lightsNotConfigured} disabled={lifecycleLocked} statusBar />
          </span>
        )}
        {!anyOutputOffered && (
          <span className="text-xs text-gray-400">None enabled in Preferences</span>
        )}
      </div>
    </div>
  )
}

export default StatusBar
