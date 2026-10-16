/**
 * The bound on each preference the settings save checks a value against. The save and the prefs
 * load both read this table, so a value on disk loads as one the save would write.
 */
import {
  CUE_CONSISTENCY_WINDOW_MS_MAX,
  CUE_CONSISTENCY_WINDOW_MS_MIN,
} from '../../shared/cueConsistencyWindow'
import {
  DMX_OUTPUT_REFRESH_RATE_HZ_MAX,
  DMX_OUTPUT_REFRESH_RATE_HZ_MIN,
} from '../../shared/dmxOutputRefresh'
import { YARG_CUE_MAX_LIFETIME_MS_MAX } from '../../shared/yargCueLifetime'

/** A range of whole numbers. */
export interface PreferenceRange {
  readonly min: number
  readonly max: number
}

/** The values a preference may hold, and the one a stored value outside them loads as. */
export interface PreferenceChoice {
  readonly choices: readonly string[]
  readonly fallback: string
}

export const STAGE_KIT_PRIORITIES = ['prefer-for-tracked', 'random', 'never'] as const

const BRIGHTNESS_LEVEL: PreferenceRange = { min: 0, max: 255 }

/** A persisted window edge, up to wide enough for any real multi-monitor desktop. */
const WINDOW_EDGE: PreferenceRange = { min: 1, max: 100000 }

/** Each bounded preference by its path, with `*` standing for every cue domain. */
export const PREFERENCE_BOUNDS = {
  'globalDmxPublishingRateHz': {
    min: DMX_OUTPUT_REFRESH_RATE_HZ_MIN,
    max: DMX_OUTPUT_REFRESH_RATE_HZ_MAX,
  },
  'cueConsistencyWindow': {
    min: CUE_CONSISTENCY_WINDOW_MS_MIN,
    max: CUE_CONSISTENCY_WINDOW_MS_MAX,
  },
  'effectDebounce': { min: 0, max: 60000 },
  'yargFallbackCueTimeMs': { min: 0, max: 600000 },
  'yargCueMaxLifetimeMs': { min: 0, max: YARG_CUE_MAX_LIFETIME_MS_MAX },
  'brightness.low': BRIGHTNESS_LEVEL,
  'brightness.medium': BRIGHTNESS_LEVEL,
  'brightness.high': BRIGHTNESS_LEVEL,
  'brightness.max': BRIGHTNESS_LEVEL,
  'windowState.width': WINDOW_EDGE,
  'windowState.height': WINDOW_EDGE,
  'cueEditorWindowState.width': WINDOW_EDGE,
  'cueEditorWindowState.height': WINDOW_EDGE,
  'audioPreviewWindowState.width': WINDOW_EDGE,
  'audioPreviewWindowState.height': WINDOW_EDGE,
  'dmxPreviewWindowState.width': WINDOW_EDGE,
  'dmxPreviewWindowState.height': WINDOW_EDGE,
  'cueDomains.*.probabilityPercent': { min: 0, max: 100 },
  'cueDomains.*.minimumHoldMs': { min: 0, max: 600000 },
  'stageKitPrefs.yargPriority': { choices: STAGE_KIT_PRIORITIES, fallback: 'random' },
} as const satisfies Record<string, PreferenceRange | PreferenceChoice>

/** The whole number in `range` nearest `value`. */
export function clampToRange(value: number, range: PreferenceRange): number {
  return Math.round(Math.min(range.max, Math.max(range.min, value)))
}
