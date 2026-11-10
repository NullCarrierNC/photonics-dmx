import type { VENUE_SIZES } from '../cues/types/cueTypes'
import type { NetCueMode } from '../cues/types/nodeCueTypes'
import type { StarPowerPlayers } from './starPowerFrame'
import type { CaptureSummary } from './capture/captureReplay'
import type { SpectrumShape } from './AudioFrameDriver'

export type VenueSize = (typeof VENUE_SIZES)[number]

/** The cue domain a simulated library belongs to. */
export type SimDomain = NetCueMode | 'audio'

/** A single scheduled scenario step, applied at `at` ms after the run starts. */
export interface ScenarioEntry {
  /** Milliseconds from the start of the run. */
  at: number
  /**
   * One-shot YARG event to inject on this frame, e.g. `keyframe-next`, `measure`,
   * `drum-red`, `guitar-blue`, `vocal-note`, `vocal-note-off`.
   */
  event?: string
  /** Change the live beats-per-minute from this point on (0 disables auto beats). */
  bpm?: number
  /** Change the venue size from this point on. */
  venue?: VenueSize
  /** Switch the cue under test from this point on (stops the previous cue first). */
  cue?: string
  /**
   * Play this secondary cue over the running primary from this point on. The primary keeps running
   * and the frames carry the secondary, as YARG sends them. An empty string puts the primary
   * back in the frames. On an audio library a strobe cue fills the strobe slot and any other cue
   * the secondary.
   */
  secondary?: string
  /** Audio only: the input level from 0 to 1 from this point on. */
  level?: number
  /**
   * Audio only: where the spectrum holds its sound from this point on, in every band (`flat`) or
   * in the bass, mid or treble range alone. A run starts flat.
   */
  spectrum?: SpectrumShape
  /** RB3 only: set the StageKit LED bank masks the cue mirrors from this point on. */
  ledBanks?: LedBanks
  /** RB3 only: set the fog machine state from this point on. */
  fog?: boolean
  /** YARG only: whether each player in the song has star power active from this point on. */
  starPower?: StarPowerPlayers
}

/** The four StageKit LED bank masks, one bit per ring position. */
export interface LedBanks {
  red: number
  green: number
  blue: number
  yellow: number
}

/** Per-light colour observation captured from the LightStateManager at a point in time. */
export interface SimLightSample {
  red: number
  green: number
  blue: number
  intensity: number
  opacity: number
  blendMode: string
  /** Normalised pan, 0 to 100, on a light a motion cue has aimed. */
  pan?: number
  /** Normalised tilt, 0 to 100, on a light a motion cue has aimed. */
  tilt?: number
}

/** One recorded row of the simulation: every light's state plus any events that fired. */
export interface SimSample {
  timeMs: number
  /** Keyed by light id; null when the light has no state yet (never been driven). */
  lights: Record<string, SimLightSample | null>
  /** Scenario-driven events/state changes attributed to this row (for annotation). */
  events: string[]
}

/** Ordered light ids per physical group, for rendering rows in a stable order. */
export interface SimLightOrder {
  front: string[]
  back: string[]
  strobe: string[]
}

/** When the simulator records a row: on an interval, or at every light-state publish. */
export type SimSampling = 'interval' | 'publish'

/** The full result of a simulation run. */
export interface SimTimeline {
  /** The cue under test, or `capture` on a capture replay. */
  cue: string
  library: string
  /** The venue at the end of the run. */
  venue: VenueSize
  /** The BPM at the end of the run. */
  bpm: number
  durationMs: number
  sampleIntervalMs: number
  sampling: SimSampling
  /** The cue re-dispatch rate, or 0 on a capture replay, whose own frames keep the cue alive. */
  frameRateHz: number
  lightOrder: SimLightOrder
  samples: SimSample[]
  /** On a capture replay, what the replayed window held. */
  capture?: CaptureSummary
}
