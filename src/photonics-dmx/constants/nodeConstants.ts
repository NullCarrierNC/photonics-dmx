/**
 * Shared constants for the node system.
 * Single source of truth for pattern filters, light groups, and cue data properties.
 */

import type { LightTarget, LocationGroup } from '../types'

// ============================================================================
// Light Pattern Filters
// ============================================================================

/**
 * Light targets used for pattern filtering (static filters only, excludes linear/random)
 * Note: 'all' is excluded since we have explicit array properties (all-lights-array, front-lights-array, back-lights-array)
 */
export const PATTERN_TARGETS = [
  'even',
  'odd',
  'half-1',
  'half-2',
  'outter-half-major',
  'outter-half-minor',
  'inner-half-major',
  'inner-half-minor',
  'third-1',
  'third-2',
  'third-3',
  'quarter-1',
  'quarter-2',
  'quarter-3',
  'quarter-4',
] as const satisfies readonly LightTarget[]

export type PatternTarget = (typeof PATTERN_TARGETS)[number]

export function isPatternTarget(value: unknown): value is PatternTarget {
  return typeof value === 'string' && (PATTERN_TARGETS as readonly string[]).includes(value)
}

/**
 * Location groups for config data light patterns.
 * Derived from LocationGroup, excludes 'strobe' since strobes are handled separately.
 */
export const CONFIG_LIGHT_GROUPS = ['front', 'back'] as const satisfies readonly LocationGroup[]
export type ConfigLightGroup = (typeof CONFIG_LIGHT_GROUPS)[number]

/** The groups each whole-group light-array config property holds every light of. */
export const CONFIG_LIGHT_ARRAY_GROUPS: ReadonlyMap<string, readonly LocationGroup[]> = new Map([
  ['all-lights-array', ['front', 'back']],
  ['front-lights-array', ['front']],
  ['back-lights-array', ['back']],
  ['strobe-lights-array', ['strobe']],
])

// Helper to generate pattern property IDs (used only for constant generation)
const makePatternPropertyId = (group: ConfigLightGroup, target: PatternTarget): string =>
  `${group}-lights-${target}`

/**
 * All pattern filter property IDs, generated from groups × targets
 */
export const PATTERN_FILTER_PROPERTIES = CONFIG_LIGHT_GROUPS.flatMap((group) =>
  PATTERN_TARGETS.map((target) => makePatternPropertyId(group, target)),
)

// ============================================================================
// Config Data Properties
// ============================================================================

/**
 * Base config data properties (counts and arrays)
 */
export const BASE_CONFIG_DATA_PROPERTIES = [
  'total-lights',
  'front-lights-count',
  'back-lights-count',
  'shortest-flash-ms',
  'first-flash-ms',
  'all-lights-array',
  'front-lights-array',
  'back-lights-array',
  'strobe-lights-array',
] as const

/**
 * All config data properties including pattern filters
 */
export const ALL_CONFIG_DATA_PROPERTIES = [
  ...BASE_CONFIG_DATA_PROPERTIES,
  ...PATTERN_FILTER_PROPERTIES,
] as const

// ============================================================================
// Cue Data Properties
// ============================================================================

/**
 * YARG cue data properties
 */
export const NET_CUE_DATA_PROPERTIES = [
  'cue-name',
  'cue-type',
  'previous-cue',
  'execution-count',
  'bpm',
  'beat-duration-ms',
  'song-section',
  'current-scene',
  'beat-type',
  'keyframe',
  'venue-size',
  'guitar-note-count',
  'bass-note-count',
  'drum-note-count',
  'keys-note-count',
  'total-score',
  'performer',
  'bonus-effect',
  'fog-state',
  'player-count',
  'star-power-active',
  'star-power-active-count',
  'star-power-max-percent',
  'player-1-star-power',
  'player-2-star-power',
  'player-3-star-power',
  'player-4-star-power',
  'player-1-star-power-active',
  'player-2-star-power-active',
  'player-3-star-power-active',
  'player-4-star-power-active',
  'time-since-cue-start',
  'time-since-last-cue',
  // RB3 StageKit LED / effect state (populated by the RB3 cue-mode processor).
  'led-color',
  'led-states',
  'led-count',
  'led-red-states',
  'led-green-states',
  'led-blue-states',
  'led-yellow-states',
  'led-1-on',
  'led-2-on',
  'led-3-on',
  'led-4-on',
  'led-5-on',
  'led-6-on',
  'led-7-on',
  'led-8-on',
  'led-1-color',
  'led-2-color',
  'led-3-color',
  'led-4-color',
  'led-5-color',
  'led-6-color',
  'led-7-color',
  'led-8-color',
  'strobe-state',
] as const

/**
 * Audio cue data properties
 */
export const AUDIO_CUE_DATA_PROPERTIES = [
  'cue-name',
  'cue-type-id',
  'execution-count',
  'timestamp',
  'overall-level',
  'bpm',
  'beat-detected',
  'energy',
  'enabled-band-count',
  'audio-amplitude',
  'audio-energy',
  'audio-peak-frequency',
  'audio-bpm',
  'audio-beat-duration-ms',
  'audio-beat-detected',
  'audio-overall-level',
  'trigger-level',
  'trigger-frequency-min',
  'trigger-frequency-max',
  'trigger-peak-frequency',
  'trigger-band-amplitude',
  'trigger-band-flatness',
  'trigger-band-crest',
  'trigger-band-centroid',
  'trigger-band-onset',
  'event-raw-value',
  'spectral-centroid',
  'spectral-flatness',
  'spectral-rolloff',
  'spectral-crest',
  'spectral-spread',
  'hfc-onset',
  'zero-crossing-rate',
  'chromagram-c',
  'chromagram-cs',
  'chromagram-d',
  'chromagram-ds',
  'chromagram-e',
  'chromagram-f',
  'chromagram-fs',
  'chromagram-g',
  'chromagram-gs',
  'chromagram-a',
  'chromagram-as',
  'chromagram-b',
  'detected-key',
  'detected-key-strength',
] as const

// ============================================================================
// Layers
// ============================================================================

/** The blackout's own layer, above everything else. The sequencer refuses any submission on it. */
export const BLACKOUT_LAYER = 255

/** The highest layer an action may draw on, the one under the blackout. */
export const MAX_NODE_LAYER = BLACKOUT_LAYER - 1

/** Where a blackout leaves a stopped motion pattern's aim, under every layer an action draws on. */
export const HELD_AIM_LAYER = -1

// ============================================================================
// Motion
// ============================================================================

/** The fastest a motion pattern runs, in Hz, on every path. A cue asking for more runs at this. */
export const MAX_MOTION_PATTERN_SPEED_HZ = 2
