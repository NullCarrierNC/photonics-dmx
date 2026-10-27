/**
 * Cue selection payloads: cue and motion selection modes, cue types, cue refs and disabled cue maps.
 */

import type { AudioCueType } from '../../../photonics-dmx/cues/types/audioCueTypes'
import type { ValidationResult } from './primitives'
import type { PreferredCueEntry } from '../../../photonics-dmx/cues/registries/preferredCueRoll'
import { keptPreferredCueEntries, PREFERRED_CUE_TOTAL_MAX } from '../../../shared/preferredCueList'
import {
  CUE_GROUP_WEIGHT_MAX,
  isCueGroupWeights,
  type CueGroupWeights,
} from '../../../shared/cueGroupWeights'
import {
  CUE_DOMAINS,
  isCueDomain,
  type CueDomain,
} from '../../../services/configuration/cueDomainTypes'
import {
  CueType,
  DrumNoteType,
  InstrumentNoteType,
} from '../../../photonics-dmx/cues/types/cueTypes'
import { AudioCueRegistry } from '../../../photonics-dmx/cues/registries/AudioCueRegistry'
import { STAGE_KIT_PRIORITIES } from '../../../services/configuration/preferenceBounds'
import {
  isPlainObject,
  isNonEmptyString,
  validateNumberInRange,
  validateStringUnion,
} from './primitives'
import { MAX_BPM, MIN_BPM } from '../../../photonics-dmx/listeners/YARG/yargFieldBounds'

const YARG_AUDIO_MOTION_SELECTION_MODES = ['oncePerSong', 'perCueChange', 'none'] as const
const CUE_GROUP_SELECTION_MODES = ['oncePerSong', 'withinSong'] as const
export const RB3_PROCESSING_MODES = ['direct', 'cue'] as const

export type YargAudioMotionSelectionMode = (typeof YARG_AUDIO_MOTION_SELECTION_MODES)[number]
export type CueGroupSelectionMode = (typeof CUE_GROUP_SELECTION_MODES)[number]
export type StageKitPriority = (typeof STAGE_KIT_PRIORITIES)[number]

export function validateMotionSelectionMode(
  value: unknown,
): ValidationResult<YargAudioMotionSelectionMode> {
  return validateStringUnion(value, YARG_AUDIO_MOTION_SELECTION_MODES, 'selection mode')
}

export function validateCueGroupSelectionMode(
  value: unknown,
): ValidationResult<CueGroupSelectionMode> {
  return validateStringUnion(value, CUE_GROUP_SELECTION_MODES, 'cue group selection mode')
}

export function validateStageKitPriority(value: unknown): ValidationResult<StageKitPriority> {
  return validateStringUnion(value, STAGE_KIT_PRIORITIES, 'stage kit priority')
}

const CUE_TYPE_VALUES = new Set<string>(Object.values(CueType))

/**
 * Structural validation for a YARG `CueType`. Returns the narrowed enum value on success.
 */
export function validateCueType(value: unknown): ValidationResult<CueType> {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return { ok: false, error: 'cueType is required' }
  }
  if (!CUE_TYPE_VALUES.has(value)) {
    return { ok: false, error: `cueType '${value}' is not a known CueType` }
  }
  return { ok: true, value: value as CueType }
}

const VENUE_SIZES = ['NoVenue', 'Small', 'Large'] as const

/** The venue, BPM and cue group a simulation runs with. */
interface SimulationOptions {
  venueSize?: (typeof VENUE_SIZES)[number]
  bpm?: number
  cueGroup?: string
}

/**
 * What a test-effect start runs: a known cue type, with the venue, BPM and cue group it asks for.
 */
export interface TestEffectRequest extends SimulationOptions {
  effectId: CueType
}

/** What a simulate button sends: its options and the cue being simulated, when there is one. */
export interface SimulationContextRequest extends SimulationOptions {
  effectId?: CueType
}

/**
 * Reads the simulation options off a payload. The BPM is held to the range the YARG listener
 * accepts from the game, so a simulated song can do nothing a real one cannot.
 */
function readSimulationOptions(
  data: Record<string, unknown>,
  into: SimulationOptions,
): ValidationResult<void> {
  if (data.venueSize !== undefined) {
    const venueSize = validateStringUnion(data.venueSize, VENUE_SIZES, 'venueSize')
    if (!venueSize.ok) return venueSize
    into.venueSize = venueSize.value
  }
  if (data.bpm !== undefined) {
    const bpm = validateNumberInRange(data.bpm, MIN_BPM, MAX_BPM, 'bpm')
    if (!bpm.ok) return bpm
    into.bpm = bpm.value
  }
  if (data.cueGroup !== undefined) {
    if (typeof data.cueGroup !== 'string') {
      return { ok: false, error: 'cueGroup must be a string' }
    }
    into.cueGroup = data.cueGroup
  }
  return { ok: true, value: undefined }
}

/** Validates a test-effect start. */
export function validateTestEffectPayload(data: unknown): ValidationResult<TestEffectRequest> {
  if (!isPlainObject(data)) {
    return { ok: false, error: 'Invalid test effect payload' }
  }
  const effectId = validateCueType(data.effectId)
  if (!effectId.ok) return effectId
  const request: TestEffectRequest = { effectId: effectId.value }
  const options = readSimulationOptions(data, request)
  return options.ok ? { ok: true, value: request } : options
}

/** Validates the context a simulated beat, measure, keyframe or note carries. None is fine. */
export function validateSimulationContextPayload(
  data: unknown,
): ValidationResult<SimulationContextRequest> {
  if (data === undefined) {
    return { ok: true, value: {} }
  }
  if (!isPlainObject(data)) {
    return { ok: false, error: 'Invalid simulation payload' }
  }
  const request: SimulationContextRequest = {}
  if (data.effectId !== undefined && data.effectId !== null) {
    const effectId = validateCueType(data.effectId)
    if (!effectId.ok) return effectId
    request.effectId = effectId.value
  }
  const options = readSimulationOptions(data, request)
  return options.ok ? { ok: true, value: request } : options
}

const INSTRUMENT_NOTES = {
  guitar: Object.values(InstrumentNoteType),
  bass: Object.values(InstrumentNoteType),
  keys: Object.values(InstrumentNoteType),
  drums: Object.values(DrumNoteType),
} as const satisfies Record<string, readonly string[]>

export type SimulatedInstrument = keyof typeof INSTRUMENT_NOTES

/** A simulated note: an instrument, a note that instrument plays, and the simulation context. */
export interface InstrumentNoteRequest extends SimulationContextRequest {
  instrument: SimulatedInstrument
  noteType: string
}

export function validateInstrumentNotePayload(
  data: unknown,
): ValidationResult<InstrumentNoteRequest> {
  if (!isPlainObject(data)) {
    return { ok: false, error: 'Invalid instrument note payload' }
  }
  const instrument = validateStringUnion(
    data.instrument,
    Object.keys(INSTRUMENT_NOTES) as SimulatedInstrument[],
    'instrument',
  )
  if (!instrument.ok) return instrument
  const notes: readonly string[] = INSTRUMENT_NOTES[instrument.value]
  if (typeof data.noteType !== 'string' || !notes.includes(data.noteType)) {
    return { ok: false, error: `Unknown ${instrument.value} note: ${String(data.noteType)}` }
  }
  const context = validateSimulationContextPayload(data)
  if (!context.ok) return context
  return {
    ok: true,
    value: { ...context.value, instrument: instrument.value, noteType: data.noteType },
  }
}

/** The players a simulated star power toggle names. */
export type SimulatedStarPowerPlayer = 1 | 2 | 3 | 4

/** A simulated player's star power going on or off, and the simulation context. */
export interface StarPowerRequest extends SimulationContextRequest {
  player: SimulatedStarPowerPlayer
  active: boolean
  /** How many players are in the song, four when omitted. */
  players?: SimulatedStarPowerPlayer
}

export function validateStarPowerPayload(data: unknown): ValidationResult<StarPowerRequest> {
  if (!isPlainObject(data)) {
    return { ok: false, error: 'Invalid star power payload' }
  }
  const player = data.player
  if (player !== 1 && player !== 2 && player !== 3 && player !== 4) {
    return { ok: false, error: `Unknown star power player: ${String(player)}` }
  }
  if (typeof data.active !== 'boolean') {
    return { ok: false, error: 'active must be a boolean' }
  }
  const players = data.players
  if (players !== undefined && players !== 1 && players !== 2 && players !== 3 && players !== 4) {
    return { ok: false, error: `Unknown star power player count: ${String(players)}` }
  }
  if (players !== undefined && player > players) {
    return { ok: false, error: `Player ${player} is not one of the song's ${players} players` }
  }
  const context = validateSimulationContextPayload(data)
  if (!context.ok) return context
  const request: StarPowerRequest = { ...context.value, player, active: data.active }
  return { ok: true, value: players === undefined ? request : { ...request, players } }
}

/**
 * Validates an audio cue type against the runtime AudioCueRegistry. Optionally restricts to
 * currently-enabled cues; defaults to the full registered set so handlers can decide.
 */
export function validateAudioCueType(
  value: unknown,
  options: { onlyEnabled?: boolean } = {},
): ValidationResult<AudioCueType> {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return { ok: false, error: 'cueType is required' }
  }
  const registry = AudioCueRegistry.getInstance()
  const known = registry.getAvailableCueTypes(!options.onlyEnabled)
  if (!known.includes(value)) {
    return { ok: false, error: `audio cueType '${value}' is not registered` }
  }
  return { ok: true, value }
}

/**
 * Validates a `{ groupId, cueId }` cue-ref payload (or null). Used by the audio/YARG motion
 * "active cue ref" channels.
 */
export function validateCueRefPayload(
  value: unknown,
): ValidationResult<{ groupId: string; cueId: string } | null> {
  if (value === null || value === undefined) {
    return { ok: true, value: null }
  }
  if (!isPlainObject(value)) {
    return { ok: false, error: 'cue ref must be an object with groupId and cueId' }
  }
  const groupId = typeof value.groupId === 'string' ? value.groupId.trim() : ''
  const cueId = typeof value.cueId === 'string' ? value.cueId.trim() : ''
  if (!groupId || !cueId) {
    return { ok: false, error: 'groupId and cueId are required' }
  }
  return { ok: true, value: { groupId, cueId } }
}

/**
 * Validates a whole Preferred Cue List. Every entry has to be one the stored list can keep.
 */
export function validatePreferredCueList(value: unknown): ValidationResult<PreferredCueEntry[]> {
  const kept = keptPreferredCueEntries(value)
  if (kept === null) {
    return { ok: false, error: 'preferredCueList must be an array' }
  }
  if (!Array.isArray(value) || kept.length !== value.length) {
    return {
      ok: false,
      error: `preferredCueList entries need a cue type, a group and a whole percent, one per cue type and group, totalling ${PREFERRED_CUE_TOTAL_MAX} at most per cue type`,
    }
  }
  return { ok: true, value: kept }
}

/** Validates a cue domain name. */
export function validateCueDomain(value: unknown): ValidationResult<CueDomain> {
  if (!isCueDomain(value)) {
    return { ok: false, error: `domain must be one of ${CUE_DOMAINS.join(', ')}` }
  }
  return { ok: true, value }
}

/** Validates a domain's group weights: whole numbers from 0 to 100 keyed by group id. */
export function validateCueGroupWeightsPayload(
  value: unknown,
): ValidationResult<{ domain: CueDomain; weights: CueGroupWeights }> {
  if (!isPlainObject(value)) {
    return { ok: false, error: 'group weights payload must be an object' }
  }
  const domain = validateCueDomain(value.domain)
  if (!domain.ok) return domain
  if (!isCueGroupWeights(value.weights)) {
    return {
      ok: false,
      error: `group weights must be whole numbers from 0 to ${CUE_GROUP_WEIGHT_MAX}`,
    }
  }
  return { ok: true, value: { domain: domain.value, weights: { ...value.weights } } }
}

/**
 * Validates per-group disabled cue id maps (Preferences → registry).
 */
export function validateDisabledCuesMap(
  value: unknown,
  fieldName: string,
): ValidationResult<Record<string, string[]>> {
  if (!isPlainObject(value)) {
    return { ok: false, error: `${fieldName} must be an object` }
  }
  const out: Record<string, string[]> = {}
  for (const [groupId, arr] of Object.entries(value)) {
    if (!isNonEmptyString(groupId)) {
      return { ok: false, error: `${fieldName} keys must be non-empty strings` }
    }
    if (!Array.isArray(arr)) {
      return { ok: false, error: `${fieldName}.${groupId} must be an array` }
    }
    const ids: string[] = []
    for (const entry of arr) {
      if (!isNonEmptyString(entry)) {
        return { ok: false, error: `${fieldName}.${groupId} must contain only non-empty strings` }
      }
      ids.push(entry.trim())
    }
    out[groupId] = ids
  }
  return { ok: true, value: out }
}
