import React, { useRef } from 'react'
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
import { useWrapAlignedColumns } from '../hooks/useWrapAlignedColumns'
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
function heldInputReason(
  running: boolean,
  holdReason: string | null,
  lifecycleLocked: boolean,
  runningOther: string | null,
): string | undefined {
  if (lifecycleLocked) return holdReason ?? undefined
  if (running) return undefined
  if (holdReason) return holdReason
  if (runningOther) return `Only one input runs at a time. Turn off ${runningOther} first.`
  return undefined
}

// Each group is a label beside its own wrapping row of switches, so wrapped switches stay clear of
// the label column.
const GROUP = 'flex items-start gap-x-4'
const GROUP_LABEL = 'text-xs text-gray-400 py-0.5 shrink-0 min-w-(--group-label-width)'
const SWITCH_ROW = 'flex flex-wrap items-center gap-x-4 gap-y-2'
const SWITCH_SLOT = 'shrink-0 whitespace-nowrap min-w-(--switch-slot-width)'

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
  const {
    lifecycleLocked,
    lightsNotConfigured,
    sharedHoldReason,
    inputsNotReady,
    inputHoldReason,
  } = useIoSwitchHolds()
  const barRef = useRef<HTMLDivElement>(null)
  useWrapAlignedColumns(barRef)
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
    heldInputReason(running, inputHoldReason, lifecycleLocked, runningInput(input))
  const outputTitle = (running: boolean) =>
    lifecycleLocked || (lightsNotConfigured && !running) ? sharedHoldReason ?? undefined : undefined

  return (
    <div
      ref={barRef}
      className="bg-gray-800 text-white px-4 py-2 flex flex-wrap items-center gap-x-8 gap-y-2">
      <div className={GROUP} role="group" aria-label="Mode">
        <span className={GROUP_LABEL} data-group-label>
          Mode:
        </span>
        <div className={SWITCH_ROW}>
          <span className={SWITCH_SLOT} data-switch-slot title={inputTitle(isYargEnabled, 'yarg')}>
            <ListenerToggle
              listener="yarg"
              notReady={inputsNotReady}
              disabled={lifecycleLocked}
              statusBar
            />
          </span>
          <span className={SWITCH_SLOT} data-switch-slot title={inputTitle(isRb3Enabled, 'rb3')}>
            <ListenerToggle
              listener="rb3"
              notReady={inputsNotReady}
              disabled={lifecycleLocked}
              statusBar
            />
          </span>
          {showAudioToggle && (
            <span
              className={SWITCH_SLOT}
              data-switch-slot
              title={inputTitle(isAudioEnabled, 'audio')}>
              <AudioToggle notReady={inputsNotReady} disabled={lifecycleLocked} statusBar />
            </span>
          )}
          {isAudioEnabled && (
            <span className={SWITCH_SLOT} data-switch-slot>
              <AudioGameModeToggle disabled={lifecycleLocked} statusBar />
            </span>
          )}
        </div>
      </div>

      <div className={GROUP} role="group" aria-label="DMX Out">
        <span className={GROUP_LABEL} data-group-label>
          DMX Out:
        </span>
        <div className={SWITCH_ROW}>
          {outputs?.sacnEnabled && (
            <span className={SWITCH_SLOT} data-switch-slot title={outputTitle(isSacnEnabled)}>
              <SacnToggle notReady={lightsNotConfigured} disabled={lifecycleLocked} statusBar />
            </span>
          )}
          {outputs?.artNetEnabled && (
            <span className={SWITCH_SLOT} data-switch-slot title={outputTitle(isArtNetEnabled)}>
              <ArtNetToggle notReady={lightsNotConfigured} disabled={lifecycleLocked} statusBar />
            </span>
          )}
          {outputs?.enttecProEnabled && (
            <span className={SWITCH_SLOT} data-switch-slot title={outputTitle(isEnttecProEnabled)}>
              <EnttecProToggle
                notReady={lightsNotConfigured}
                disabled={lifecycleLocked}
                statusBar
              />
            </span>
          )}
          {outputs?.openDmxEnabled && (
            <span className={SWITCH_SLOT} data-switch-slot title={outputTitle(isOpenDmxEnabled)}>
              <OpenDmxToggle notReady={lightsNotConfigured} disabled={lifecycleLocked} statusBar />
            </span>
          )}
          {!anyOutputOffered && (
            <span className="text-xs text-gray-400">None enabled in Preferences</span>
          )}
        </div>
      </div>
    </div>
  )
}

export default StatusBar
