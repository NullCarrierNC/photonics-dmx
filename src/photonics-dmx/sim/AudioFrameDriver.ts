import type { AudioCueHandler } from '../cueHandlers/AudioCueHandler'
import { DEFAULT_AUDIO_CONFIG } from '../listeners/Audio/AudioConfig'
import type { AudioConfig, AudioLightingData } from '../listeners/Audio/AudioTypes'
import { hfc } from '../listeners/Audio/SpectralFeatureExtractor'
import type { FrameTransient, SimDriver } from './FrameDriver'

/**
 * Where a frame's spectrum holds its sound: in every bin, or only in the bins a band trigger over
 * the bass, mid or treble range reads.
 */
export const SPECTRUM_SHAPES = {
  flat: null,
  bass: { minHz: 20, maxHz: 250 },
  mid: { minHz: 250, maxHz: 4000 },
  treble: { minHz: 4000, maxHz: 20000 },
} as const

export type SpectrumShape = keyof typeof SPECTRUM_SHAPES

export function isSpectrumShape(value: unknown): value is SpectrumShape {
  return typeof value === 'string' && Object.keys(SPECTRUM_SHAPES).includes(value)
}

/** Live audio state shared across dispatched frames. */
export interface AudioFrameState {
  /** The audio cue in the primary slot. */
  cue: string
  /** The audio cue in the secondary slot, or null for none. */
  secondary: string | null
  /** The audio strobe cue, or null for none. */
  strobe: string | null
  bpm: number
  /** Input level from 0 to 1, which each bin of the spectrum that holds sound reads. */
  level: number
  /** Where the spectrum holds its sound. Omitted means flat, so every band reads the level. */
  spectrum?: SpectrumShape
}

const SAMPLE_RATE = 48000
const CONFIG: AudioConfig = { ...DEFAULT_AUDIO_CONFIG, enabled: true }

/**
 * Synthesises one audio analysis frame from the live {@link AudioFrameState} and hands it to the
 * {@link AudioCueHandler}, as the audio processor does for each captured frame. A beat transient
 * marks its frame as a detected beat and raises the beat on the sequencer once the frame's cues
 * are dispatched, without waiting on them.
 */
export class AudioFrameDriver implements SimDriver {
  constructor(
    private readonly handler: AudioCueHandler,
    private readonly getState: () => AudioFrameState,
    private readonly onBeat: () => void,
  ) {}

  public async dispatch(transient: FrameTransient = {}): Promise<void> {
    const state = this.getState()
    const dispatched = this.handler.handleAudioData(
      audioAnalysisFrame(state, transient.beat !== undefined),
      CONFIG,
      { primary: state.cue, secondary: state.secondary, strobe: state.strobe },
      CONFIG.bands.length,
    )
    if (transient.beat !== undefined) {
      this.onBeat()
    }
    await dispatched
  }

  public stopCues(): void {
    this.handler.clearCurrentCue()
  }

  public shutdown(): void {
    this.handler.destroy()
  }
}

/**
 * One audio analysis frame at the state's level and tempo. Each bin its spectrum shape holds sound
 * in reads the level and every other bin reads silence, the overall energy reads the level, and
 * the HFC is read from the spectrum as the audio capture reads it.
 */
export function audioAnalysisFrame(
  state: Pick<AudioFrameState, 'level' | 'bpm' | 'spectrum'>,
  beat: boolean,
): AudioLightingData {
  const level = Math.max(0, Math.min(1, state.level))
  const spectrum = shapedSpectrum(state.spectrum ?? 'flat', Math.round(level * 255))
  return {
    timestamp: Date.now(),
    overallLevel: level,
    bpm: state.bpm > 0 ? state.bpm : null,
    beatDetected: beat,
    energy: level,
    amplitude: level,
    rawFrequencyData: spectrum,
    sampleRate: SAMPLE_RATE,
    fftSize: CONFIG.fftSize,
    hfcOnset: hfc(spectrum),
  }
}

/**
 * The bins of a spectrum in `shape`, each one it holds sound in at `value`, picked the way
 * getBandEnergy picks a range's bins so a trigger over exactly the shape's range reads all of them.
 */
function shapedSpectrum(shape: SpectrumShape, value: number): number[] {
  const bins = new Array<number>(CONFIG.fftSize / 2).fill(0)
  const range = SPECTRUM_SHAPES[shape]
  const binSize = SAMPLE_RATE / CONFIG.fftSize
  const start = range ? Math.floor(range.minHz / binSize) : 0
  const end = range ? Math.min(Math.ceil(range.maxHz / binSize), bins.length) : bins.length
  return bins.fill(value, start, end)
}
