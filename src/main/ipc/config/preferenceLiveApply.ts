import type { DmxPublisher } from '../../../photonics-dmx/controllers/DmxPublisher'
import type {
  MasterOutputSnapshot,
  MasterOutputState,
} from '../../../photonics-dmx/controllers/MasterOutputState'
import type { VenueFrameProcessor } from '../../../photonics-dmx/controllers/VenueFrameProcessor'
import type { ConfigurationManager } from '../../../services/configuration/ConfigurationManager'
import type {
  AppPreferences,
  RendererPreferenceKey,
} from '../../../services/configuration/configurationDefaults'
import { blackoutShortcutOf, type BlackoutShortcutBinding } from '../../../shared/blackoutShortcut'
import type { DmxAccessory } from '../../../photonics-dmx/types/accessories'
import { turnOffBlackoutKeyAccessories } from '../accessory-handlers'
import { setGlobalBrightnessConfig } from '../../../photonics-dmx/helpers/dmxHelpers'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import { createLogger } from '../../../shared/logger'
import { sendToAllWindows } from '../../utils/windowUtils'

const log = createLogger('preferenceLiveApply')

/** The parts of ControllerManager a live apply reaches. */
export interface LiveApplyTargets {
  getConfig(): Pick<
    ConfigurationManager,
    'getAllPreferences' | 'getAccessories' | 'saveAccessories'
  >
  setAccessories(accessories: readonly DmxAccessory[]): void
  getDmxPublisher(): Pick<DmxPublisher, 'setOutputRateHz' | 'setWhiteChannelMixMode'> | null
  getVenueFrameProcessor(): Pick<VenueFrameProcessor, 'setVenuePostProcessingEnabled'>
  getMasterOutput(): Pick<MasterOutputState, 'update'>
  /** Cycles a running RB3 session onto the saved processing mode. */
  applyRb3ProcessingMode(): Promise<void>
}

export interface LiveApplyContext {
  controllerManager: LiveApplyTargets
  /** Rebinds the application's system-wide blackout shortcut. */
  onBlackoutShortcutChanged: (binding: BlackoutShortcutBinding) => void
  /** The master output controls as they stood when the save started. */
  masterAtSaveStart: MasterOutputSnapshot
}

/**
 * Brings the running app in line with a SAVE_PREFS write. Runs once per save, after the write,
 * with the save's payload, however many of its keys the payload carries.
 */
type LiveApply = (saved: Partial<AppPreferences>, ctx: LiveApplyContext) => void

/**
 * A preference the running app reads where it uses it, applies through a channel of its own, or
 * picks up at the next controller restart, so a SAVE_PREFS write has nothing more to do.
 */
export const PERSIST_ONLY = 'persistOnly'

const applyBrightness: LiveApply = (_saved, { controllerManager }) => {
  const brightnessConfig = controllerManager.getConfig().getAllPreferences().brightness
  if (brightnessConfig) {
    setGlobalBrightnessConfig(brightnessConfig)
  }
}

// The publisher's settings are swapped in place, so the senders and DMX output run on through
// the change.
const applyOutputRate: LiveApply = (saved, { controllerManager }) => {
  if (typeof saved.globalDmxPublishingRateHz === 'number') {
    controllerManager.getDmxPublisher()?.setOutputRateHz(saved.globalDmxPublishingRateHz)
  }
}

const applyWhiteChannelMixMode: LiveApply = (saved, { controllerManager }) => {
  if (typeof saved.whiteChannelMixMode === 'string') {
    controllerManager.getDmxPublisher()?.setWhiteChannelMixMode(saved.whiteChannelMixMode)
  }
}

const applyVenuePostProcessing: LiveApply = (saved, { controllerManager }) => {
  if (typeof saved.venuePostProcessingEnabled === 'boolean') {
    controllerManager
      .getVenueFrameProcessor()
      .setVenuePostProcessingEnabled(saved.venuePostProcessingEnabled)
  }
}

// The persisted half of the master output controls. The sidebar applies them live through
// SET_MASTER_OUTPUT before it saves, so a saved value that was live when the save started is
// already applied, and a newer live change may have replaced it while the write was on its way to
// disk. Only a value that differs, which a save from any other writer carries, applies here. The
// publisher follows the change.
const applyMasterOutput: LiveApply = (saved, { controllerManager, masterAtSaveStart }) => {
  const update: Partial<MasterOutputSnapshot> = {}
  if (
    typeof saved.masterDimmerPercent === 'number' &&
    saved.masterDimmerPercent !== masterAtSaveStart.dimmerPercent
  ) {
    update.dimmerPercent = saved.masterDimmerPercent
  }
  if (
    typeof saved.strobeOutputEnabled === 'boolean' &&
    saved.strobeOutputEnabled !== masterAtSaveStart.strobeOutputEnabled
  ) {
    update.strobeOutputEnabled = saved.strobeOutputEnabled
  }
  if (
    typeof saved.accessoriesOutputEnabled === 'boolean' &&
    saved.accessoriesOutputEnabled !== masterAtSaveStart.accessoriesOutputEnabled
  ) {
    update.accessoriesOutputEnabled = saved.accessoriesOutputEnabled
  }
  controllerManager.getMasterOutput().update(update)
}

// Both halves of the blackout shortcut rebind from here: the OS hook in this process, and the
// renderer listener in every window, including the one that just saved. The pair is read back from
// the merged preferences, since a save may carry only one of them. An accessory holding a key the
// new binding takes is turned off.
const applyBlackoutShortcut: LiveApply = (
  _saved,
  { controllerManager, onBlackoutShortcutChanged },
) => {
  const binding = blackoutShortcutOf(controllerManager.getConfig().getAllPreferences())
  onBlackoutShortcutChanged(binding)
  sendToAllWindows(RENDERER_RECEIVE.BLACKOUT_SHORTCUT_CHANGED, binding)
  turnOffBlackoutKeyAccessories(controllerManager, binding).catch((error) => {
    log.error('Could not save the accessories turned off on the blackout key:', error)
  })
}

// The coordinator reads the mode when RB3 is enabled, so the running session is cycled on the
// lifecycle queue. Fire and forget, as the RB3 toggle itself is (cue-handlers.ts): the save answers
// once the write has landed, and a start failure on the way back up reaches every window through
// RB3_ERROR, which un-toggles the listener.
const applyRb3ProcessingMode: LiveApply = (saved, { controllerManager }) => {
  if (typeof saved.rb3Prefs?.processingMode !== 'string') return
  controllerManager.applyRb3ProcessingMode().catch((error) => {
    log.error('Could not apply the RB3 processing mode:', error)
  })
}

/**
 * What a SAVE_PREFS write of each preference does to the running app. `Record` over the key union
 * makes every saved preference declare one or the other, so one added without an entry fails the
 * compile.
 */
export const PREFERENCE_LIVE_APPLY: Record<RendererPreferenceKey, LiveApply | typeof PERSIST_ONLY> =
  {
    brightness: applyBrightness,
    globalDmxPublishingRateHz: applyOutputRate,
    whiteChannelMixMode: applyWhiteChannelMixMode,
    venuePostProcessingEnabled: applyVenuePostProcessing,
    masterDimmerPercent: applyMasterOutput,
    strobeOutputEnabled: applyMasterOutput,
    accessoriesOutputEnabled: applyMasterOutput,
    blackoutShortcutKey: applyBlackoutShortcut,
    blackoutShortcutScope: applyBlackoutShortcut,
    rb3Prefs: applyRb3ProcessingMode,

    // Read where they are used.
    effectDebounce: PERSIST_ONLY,
    complex: PERSIST_ONLY,
    stageKitPrefs: PERSIST_ONLY,
    allowMultipleActiveRigs: PERSIST_ONLY,
    advancedModeEnabled: PERSIST_ONLY,
    videoLagCompensationMs: PERSIST_ONLY,
    audioLagCompensationMs: PERSIST_ONLY,
    simulationSettings: PERSIST_ONLY,
    leftMenuCollapsed: PERSIST_ONLY,
    windowState: PERSIST_ONLY,
    cueEditorWindowState: PERSIST_ONLY,
    audioPreviewWindowState: PERSIST_ONLY,
    dmxPreviewWindowState: PERSIST_ONLY,
    dmxSettingsPrefs: PERSIST_ONLY,
    activeAudioCueType: PERSIST_ONLY,

    // Applied to the running senders through the sender channels.
    enttecProConfig: PERSIST_ONLY,
    openDmxConfig: PERSIST_ONLY,
    artNetConfig: PERSIST_ONLY,
    sacnConfig: PERSIST_ONLY,
    dmxOutputConfig: PERSIST_ONLY,

    // Applied through channels of their own.
    cueDomains: PERSIST_ONLY,
    cueConsistencyWindow: PERSIST_ONLY,
    clockRate: PERSIST_ONLY,
    yargFallbackCueTimeMs: PERSIST_ONLY,
    yargCueMaxLifetimeMs: PERSIST_ONLY,
    audioConfig: PERSIST_ONLY,
    audioGameMode: PERSIST_ONLY,
    motionEnabled: PERSIST_ONLY,
  }

/**
 * Runs each live apply the saved keys call for, once, after the write has landed. One that throws
 * leaves the rest to run, and the first failure is thrown once they all have.
 */
export function applySavedPreferences(saved: Partial<AppPreferences>, ctx: LiveApplyContext): void {
  const applies = new Set<LiveApply>()
  for (const key of Object.keys(saved) as RendererPreferenceKey[]) {
    const entry = PREFERENCE_LIVE_APPLY[key]
    if (entry !== PERSIST_ONLY && entry !== undefined) {
      applies.add(entry)
    }
  }
  const failures: unknown[] = []
  for (const apply of applies) {
    try {
      apply(saved, ctx)
    } catch (error) {
      failures.push(error)
    }
  }
  if (failures.length > 0) throw failures[0]
}
