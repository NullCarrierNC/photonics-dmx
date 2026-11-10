import type { AudioCueHandler } from '../cueHandlers/AudioCueHandler'
import { DEFAULT_AUDIO_CONFIG } from '../listeners/Audio/AudioConfig'
import type { AudioConfig, AudioLightingData } from '../listeners/Audio/AudioTypes'
import { hfc } from '../listeners/Audio/SpectralFeatureExtractor'
import type { FrameTransient, SimDriver } from './FrameDriver'

/** Live audio state shared across dispatched frames. */
export interface AudioFrameState {
  /** The audio cue in the primary slot. */
  cue: string
  /** The audio cue in the secondary slot, or null for none. */
  secondary: string | null
  /** The audio strobe cue, or null for none. */
  strobe: string | null
  bpm: number
  /** Input level from 0 to 1, spread evenly over the spectrum so every band reads it. */
  level: number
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
 * One audio analysis frame at the state's level and tempo, its spectrum flat at that level so every
 * band and the overall energy read the same value, and its HFC read from that spectrum as the audio
 * capture reads it.
 */
export function audioAnalysisFrame(
  state: Pick<AudioFrameState, 'level' | 'bpm'>,
  beat: boolean,
): AudioLightingData {
  const level = Math.max(0, Math.min(1, state.level))
  const spectrum = new Array<number>(CONFIG.fftSize / 2).fill(Math.round(level * 255))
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
