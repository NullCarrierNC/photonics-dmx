import {
  DMX_OUTPUT_REFRESH_RATE_HZ_DEFAULT,
  DMX_OUTPUT_REFRESH_RATE_HZ_MAX,
  ENTTEC_PRO_DEFAULT_REFRESH_RATE_HZ,
  OPEN_DMX_DEFAULT_REFRESH_RATE_HZ,
} from '../../shared/dmxOutputRefresh'
import {
  type AudioConfig,
  type AudioGameModeConfig,
  DEFAULT_AUDIO_GAME_MODE,
} from '../../photonics-dmx/listeners/Audio/AudioTypes'
import { AudioCueType } from '../../photonics-dmx/cues/types/audioCueTypes'
import { DEFAULT_AUDIO_CONFIG } from '../../photonics-dmx/listeners/Audio'
import { createDefaultCueDomains, type CueDomainPrefs, type CueDomain } from './cueDomainTypes'
import type { ProcessingMode } from '../../photonics-dmx/processors/ProcessorManager'
import {
  DEFAULT_WHITE_CHANNEL_MIX_MODE,
  WHITE_CHANNEL_MIX_MODES,
  type WhiteChannelMixMode,
} from '../../photonics-dmx/types'
import {
  DEFAULT_MASTER_DIMMER_PERCENT,
  MASTER_DIMMER_MAX_PERCENT,
  MASTER_DIMMER_MIN_PERCENT,
} from '../../photonics-dmx/controllers/MasterOutputState'
import {
  DEFAULT_BLACKOUT_SHORTCUT_KEY,
  DEFAULT_BLACKOUT_SHORTCUT_SCOPE,
  isBlackoutShortcutKey,
  isBlackoutShortcutScope,
  type BlackoutShortcutKey,
  type BlackoutShortcutScope,
} from '../../shared/blackoutShortcut'
import { LAG_COMPENSATION_MS_DEFAULT } from '../../shared/lagCompensation'
import { YARG_CUE_MAX_LIFETIME_MS_DEFAULT } from '../../shared/yargCueLifetime'
import { CUE_CONSISTENCY_WINDOW_MS_DEFAULT } from '../../shared/cueConsistencyWindow'
import { isPlainObject } from '../../shared/plainObject'
import { DEFAULT_BRIGHTNESS_LEVELS } from '../../shared/brightnessLevels'

/** The website notice feed's settings. Main writes these, and the renderer turns them on or off. */
export interface NoticePrefs {
  /** When false, the app never fetches the feed and shows no notices from it. */
  enabled: boolean
  /** Whether the user has said yes or no to the checks. Nothing is fetched until they have. */
  permissionAnswered: boolean
  /** Notices the user has read, oldest first. */
  dismissedIds: number[]
  /** When the feed was last fetched, for diagnostics. */
  lastCheckedAt: string | null
}

/**
 * Application preferences (persisted in prefs.json).
 * Per-domain cue lists and motion settings live under `cueDomains`.
 */
export interface AppPreferences {
  enttecProConfig?: {
    port: string
    dmxSpeed: number
  }
  openDmxConfig?: {
    port: string
    dmxSpeed: number
  }
  artNetConfig?: {
    host: string
    universe: number
    net: number
    subnet: number
    port: number
    /** Unified refresh rate (Hz); drives sender cap and protocol refresh. */
    refreshRateHz?: number
  }
  sacnConfig?: {
    universe: number
    networkInterface?: string
    unicastDestination?: string
    useUnicast: boolean
    /** Unified refresh rate (Hz); drives sender cap and protocol refresh. */
    refreshRateHz?: number
  }
  brightness?: {
    low: number
    medium: number
    high: number
    max: number
  }
  cueDomains: Record<CueDomain, CueDomainPrefs>
  /** Master switch: when false, YARG and audio automatic motion layers are off. */
  motionEnabled?: boolean
  /**
   * Milliseconds with no new YARG lighting cue (while a song plays) before the auto Fallback cue
   * fires, then re-fires each window. 0 disables the feature. Default 20000.
   */
  yargFallbackCueTimeMs: number
  /**
   * Milliseconds a YARG lighting cue may hold before the next beat moves it to another group. 0
   * disables the feature, which is the default.
   */
  yargCueMaxLifetimeMs: number
  /**
   * Kept in the file so v0.7.0-alpha.7, which requires it, can still read it. Nothing in this build
   * reads it: the YARG lighting domain stores its own `consistencyWindowMs`.
   */
  cueConsistencyWindow?: number
  clockRate: number
  /**
   * Global publisher output rate cap (Hz). Sits upstream of all enabled senders and bounds how
   * often the DmxPublisher hands frames to the SenderManager, which protects cheap USB / low-end
   * sACN adapters from being fed at the render tick rate. Per-sender refresh settings still
   * pace individual wire links below this cap.
   */
  globalDmxPublishingRateHz?: number

  dmxOutputConfig?: {
    sacnEnabled: boolean
    artNetEnabled: boolean
    enttecProEnabled: boolean
    openDmxEnabled: boolean
  }
  stageKitPrefs?: {
    yargPriority: 'prefer-for-tracked' | 'random' | 'never'
  }
  rb3Prefs?: {
    /** 'direct' drives the DMX sequencer straight from StageKit packets; 'cue' dispatches an
     *  always-active RB3 gameplay cue (CueType.RB3) so node cues react to the LED state. */
    processingMode: ProcessingMode
  }
  dmxSettingsPrefs?: {
    artNetExpanded: boolean
    enttecProExpanded: boolean
    sacnExpanded: boolean
    openDmxExpanded: boolean
  }
  allowMultipleActiveRigs?: boolean
  /** When true, show audio preferences, spectrum analyzer, cue editor, multi-rig UI, and other advanced features. */
  advancedModeEnabled?: boolean
  /** How RGB fixtures carrying a `white` extra channel drive that emitter. */
  whiteChannelMixMode?: WhiteChannelMixMode
  /** When false, YARG's venue post-processing leaves DMX colour output untouched. */
  venuePostProcessingEnabled?: boolean
  /**
   * Master dimmer, as a percent of full output, applied to each fixture's dimmer channel, or to its
   * colour when it has none. The blackout latch that sits beside it in the UI is session-only and
   * absent here.
   */
  masterDimmerPercent?: number
  /** When false, strobe cues are held back from the rig: no flash, no hardware strobe channel. */
  strobeOutputEnabled?: boolean
  /** When false, every DMX accessory is held off. */
  accessoriesOutputEnabled?: boolean
  /** Which key toggles the master blackout. */
  blackoutShortcutKey?: BlackoutShortcutKey
  /** How far that key reaches. */
  blackoutShortcutScope?: BlackoutShortcutScope
  /**
   * How long DMX output is held so the rig lands with the game's picture on a display that
   * processes it. Covers YARG, RB3E, the Cue Simulator and the Console. 0 is off.
   */
  videoLagCompensationMs?: number
  /**
   * The same, for audio-reactive lighting. Separate because an AV chain delays sound and picture by
   * different amounts, and a loopback capture is early where a microphone is late. 0 is off.
   */
  audioLagCompensationMs?: number
  /** Saves leave out `enabled`, and a file from an earlier build may hold only some fields. */
  audioConfig?: Partial<Omit<AudioConfig, 'enabled'>>
  activeAudioCueType?: AudioCueType
  audioGameMode?: AudioGameModeConfig
  simulationSettings?: {
    registryType: 'YARG' | 'RB3E'
    groupId: string
    effectId: string | null
    venueSize: 'NoVenue' | 'Small' | 'Large'
    bpm: number
    instrument: 'guitar' | 'bass' | 'keys' | 'drums'
  }
  leftMenuCollapsed?: boolean
  windowState?: {
    width: number
    height: number
    x?: number
    y?: number
  }
  cueEditorWindowState?: {
    width: number
    height: number
    x?: number
    y?: number
  }
  audioPreviewWindowState?: {
    width: number
    height: number
    x?: number
    y?: number
  }
  dmxPreviewWindowState?: {
    width: number
    height: number
    x?: number
    y?: number
  }
  notices?: NoticePrefs
  /**
   * Kept in the file so v0.7.0-alpha.7, which requires it, can still read it. Nothing in this build
   * reads it.
   */
  effectDebounce?: number
  /** Kept for v0.7.0-alpha.7 like `effectDebounce`, and read by nothing in this build. */
  complex?: boolean
  /**
   * The settings version each save stamps in the data as well as on the file, where a build that
   * stamps only the file's version leaves it as it was.
   */
  prefsVersion?: number
}

/**
 * Normalizes a persisted RB3 processing mode. Prefs loaded from disk bypass IPC validation, so
 * anything other than the literal 'direct' (missing, null, or garbage) runs cue mode.
 */
export function normalizeRb3ProcessingMode(value: unknown): ProcessingMode {
  return value === 'direct' ? 'direct' : 'cue'
}

/**
 * Normalizes a persisted White Channel Mix Mode. Prefs loaded from disk bypass IPC validation, so
 * anything unrecognised falls back to the default.
 */
export function normalizeWhiteChannelMixMode(value: unknown): WhiteChannelMixMode {
  return WHITE_CHANNEL_MIX_MODES.includes(value as WhiteChannelMixMode)
    ? (value as WhiteChannelMixMode)
    : DEFAULT_WHITE_CHANNEL_MIX_MODE
}

/** Normalizes the persisted venue post-processing toggle. Absent means enabled. */
export function normalizeVenuePostProcessingEnabled(value: unknown): boolean {
  return typeof value === 'boolean' ? value : true
}

/**
 * Normalizes the persisted master dimmer level. Prefs loaded from disk bypass IPC validation, so
 * anything non-numeric or out of range reads as full output rather than darkening the rig.
 */
export function normalizeMasterDimmerPercent(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_MASTER_DIMMER_PERCENT
  }
  return Math.max(MASTER_DIMMER_MIN_PERCENT, Math.min(MASTER_DIMMER_MAX_PERCENT, Math.round(value)))
}

/** Normalizes the persisted strobe output gate. Absent means strobes are enabled. */
export function normalizeStrobeOutputEnabled(value: unknown): boolean {
  return typeof value === 'boolean' ? value : true
}

/** Normalizes the persisted accessories output gate. Absent means accessories are enabled. */
export function normalizeAccessoriesOutputEnabled(value: unknown): boolean {
  return typeof value === 'boolean' ? value : true
}

/**
 * Normalizes the persisted blackout shortcut key. Both keys are optional, so a stored prefs file
 * need not carry them, and anything unrecognised falls back to Escape rather than to a key people
 * type, which would swallow a character somewhere without the user having asked for it.
 */
export function normalizeBlackoutShortcutKey(value: unknown): BlackoutShortcutKey {
  return isBlackoutShortcutKey(value) ? value : DEFAULT_BLACKOUT_SHORTCUT_KEY
}

/**
 * Normalizes the persisted blackout shortcut scope. Anything unrecognised falls back to the in-app
 * binding rather than to the system-wide one, which would claim the key from every application.
 */
export function normalizeBlackoutShortcutScope(value: unknown): BlackoutShortcutScope {
  return isBlackoutShortcutScope(value) ? value : DEFAULT_BLACKOUT_SHORTCUT_SCOPE
}

/**
 * Preferences main alone writes, through channels of their own or from the defaults, the load and
 * the file's save. A page's save never carries them.
 */
export const MAIN_OWNED_PREFERENCE_KEYS = [
  'notices',
  'cueConsistencyWindow',
  'effectDebounce',
  'complex',
  'prefsVersion',
] as const satisfies readonly (keyof AppPreferences)[]

type MainOwnedPreferenceKey = (typeof MAIN_OWNED_PREFERENCE_KEYS)[number]

/** The preferences a page saves through SAVE_PREFS. */
export type RendererPreferenceKey = Exclude<keyof AppPreferences, MainOwnedPreferenceKey>

export const DEFAULT_NOTICE_PREFS: NoticePrefs = {
  enabled: true,
  permissionAnswered: false,
  dismissedIds: [],
  lastCheckedAt: null,
}

/** Whether a stored value is a notice id, which the feed numbers from 1. */
export const isNoticeId = (id: unknown): id is number =>
  typeof id === 'number' && Number.isInteger(id) && id > 0

/** The stored notice settings, with each field a file lacks or holds badly at its default. */
export function normalizeNoticePrefs(value: unknown): NoticePrefs {
  const stored: Record<string, unknown> = isPlainObject(value) ? value : {}
  return {
    enabled: typeof stored.enabled === 'boolean' ? stored.enabled : DEFAULT_NOTICE_PREFS.enabled,
    permissionAnswered:
      typeof stored.permissionAnswered === 'boolean'
        ? stored.permissionAnswered
        : DEFAULT_NOTICE_PREFS.permissionAnswered,
    dismissedIds: Array.isArray(stored.dismissedIds) ? stored.dismissedIds.filter(isNoticeId) : [],
    lastCheckedAt: typeof stored.lastCheckedAt === 'string' ? stored.lastCheckedAt : null,
  }
}

export const DEFAULT_PREFERENCES: AppPreferences = {
  cueDomains: createDefaultCueDomains(),
  cueConsistencyWindow: CUE_CONSISTENCY_WINDOW_MS_DEFAULT,
  motionEnabled: true,
  yargFallbackCueTimeMs: 20000,
  yargCueMaxLifetimeMs: YARG_CUE_MAX_LIFETIME_MS_DEFAULT,
  clockRate: 10,
  globalDmxPublishingRateHz: DMX_OUTPUT_REFRESH_RATE_HZ_MAX,
  activeAudioCueType: '' as AudioCueType,
  audioGameMode: DEFAULT_AUDIO_GAME_MODE,

  brightness: { ...DEFAULT_BRIGHTNESS_LEVELS },

  dmxOutputConfig: {
    sacnEnabled: true,
    artNetEnabled: false,
    enttecProEnabled: false,
    openDmxEnabled: false,
  },
  enttecProConfig: {
    port: '',
    dmxSpeed: ENTTEC_PRO_DEFAULT_REFRESH_RATE_HZ,
  },
  openDmxConfig: {
    port: '',
    dmxSpeed: OPEN_DMX_DEFAULT_REFRESH_RATE_HZ,
  },
  artNetConfig: {
    host: '',
    universe: 0,
    net: 0,
    subnet: 0,
    port: 6454,
    refreshRateHz: DMX_OUTPUT_REFRESH_RATE_HZ_DEFAULT,
  },
  sacnConfig: {
    universe: 1,
    useUnicast: false,
    unicastDestination: '',
    refreshRateHz: DMX_OUTPUT_REFRESH_RATE_HZ_DEFAULT,
  },
  stageKitPrefs: {
    yargPriority: 'random',
  },
  rb3Prefs: {
    processingMode: 'cue',
  },
  dmxSettingsPrefs: {
    artNetExpanded: false,
    enttecProExpanded: false,
    sacnExpanded: false,
    openDmxExpanded: false,
  },
  allowMultipleActiveRigs: false,
  advancedModeEnabled: false,
  whiteChannelMixMode: DEFAULT_WHITE_CHANNEL_MIX_MODE,
  venuePostProcessingEnabled: true,
  masterDimmerPercent: DEFAULT_MASTER_DIMMER_PERCENT,
  strobeOutputEnabled: true,
  accessoriesOutputEnabled: true,
  blackoutShortcutKey: DEFAULT_BLACKOUT_SHORTCUT_KEY,
  blackoutShortcutScope: DEFAULT_BLACKOUT_SHORTCUT_SCOPE,
  videoLagCompensationMs: LAG_COMPENSATION_MS_DEFAULT,
  audioLagCompensationMs: LAG_COMPENSATION_MS_DEFAULT,
  audioConfig: DEFAULT_AUDIO_CONFIG,
  notices: DEFAULT_NOTICE_PREFS,
  effectDebounce: 0,
  complex: true,
}
