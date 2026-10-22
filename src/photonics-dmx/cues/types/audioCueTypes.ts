import { AudioLightingData, AudioConfig } from '../../listeners/Audio/AudioTypes'
import type { MotionCueRef, StrobeSlot, StrobeSpeedSlot } from './cueTypes'

/**
 * AudioCueType is a free-form string so user-authored (node-based) cues can
 * register arbitrary identifiers from the node editor.
 */
export type AudioCueType = string

/** The strobe speed slot of each Stage Kit Audio strobe cue type. */
const AUDIO_STROBE_SLOTS: ReadonlyMap<AudioCueType, StrobeSpeedSlot> = new Map([
  ['audio-sk-strobe-slow', 'slow'],
  ['audio-sk-strobe-medium', 'medium'],
  ['audio-sk-strobe-fast', 'fast'],
  ['audio-sk-strobe-fastest', 'fastest'],
])

/**
 * The strobe slot an audio strobe cue of `cueType` takes. The Stage Kit Audio strobes name the
 * speed hardware strobe channels chop at. Any other audio strobe names none and takes `flash`.
 */
export function audioCueTypeToStrobeSlot(cueType: AudioCueType): StrobeSlot {
  return AUDIO_STROBE_SLOTS.get(cueType) ?? 'flash'
}

/**
 * The period of each audio strobe slot in ms, one Stage Kit Audio strobe flash: its fade-in, hold
 * and fade-out. A strobe that names no speed holds for the medium period.
 */
const AUDIO_STROBE_PERIOD_MS: Readonly<Record<StrobeSlot, number>> = {
  slow: 500,
  medium: 300,
  fast: 155,
  fastest: 85,
  flash: 300,
}

/** The period of the speed an audio strobe cue of `cueType` runs at, by its strobe speed slot. */
export function audioStrobePeriodMs(cueType: AudioCueType): number {
  return AUDIO_STROBE_PERIOD_MS[audioCueTypeToStrobeSlot(cueType)]
}

/** Registered audio motion program reference (manual picker / IPC). */
export type AudioMotionCueRef = MotionCueRef

/**
 * Context injected when execution was started from an AudioTriggerNode output path.
 * Used by cue-data getter nodes to read trigger-specific values.
 */
export interface TriggerContext {
  triggerLevel: number
  triggerFrequencyMin: number
  triggerFrequencyMax: number
  triggerPeakFrequency: number
  triggerBandAmplitude: number
  /** Config band id with best Hz overlap to the trigger range, when resolved */
  triggerMatchedBandId?: string
  /** Per-band features for the matched band (when available) */
  triggerBandFlatness?: number
  triggerBandCrest?: number
  triggerBandCentroid?: number
  /** Per-band onset strength for the matched band (when available) */
  triggerBandOnset?: number
}

/**
 * Context injected when execution was started from a non-trigger audio event (edge mode).
 * Used by cue-data getter nodes to read the raw feature value at fire time.
 */
export interface EventContext {
  /** Raw 0–1 source value at edge-fire time */
  eventRawValue: number
}

/**
 * Audio cue data structure passed to cue implementations
 */
export interface AudioCueData {
  /** Audio analysis data */
  audioData: AudioLightingData

  /** Audio configuration */
  config: AudioConfig

  /** Number of configured frequency bands (8) */
  enabledBandCount: number

  /** Timestamp of the cue execution */
  timestamp: number

  /** Execution count for this cue */
  executionCount: number

  /** Set when execution was started from an AudioTriggerNode (enter/during/exit path) */
  triggerContext?: TriggerContext

  /** Set when execution was started from a non-trigger audio event (edge mode) */
  eventContext?: EventContext
}
