import type { AudioCueData } from '../cues/types/audioCueTypes'

/**
 * A second consumer of the audio frame stream, fed alongside the DMX lighting fan-out rather than
 * through it. It follows the same primary and strobe cue types the lighting side runs, and decides for
 * itself whether its look plays; {@link AudioCueProcessor} reads that decision to know whether the
 * lighting look should be suppressed so the secondary runs solo.
 */
export interface AudioSecondaryRuntime {
  /**
   * One frame of the audio stream, alongside the primary and strobe cue types the lighting side is
   * running. The frame carries the analysis and the cue types, not the lighting side's per-cue
   * bookkeeping: `executionCount` is always 0 and `timestamp` is the wall clock at the tee, so a
   * secondary that needs a run count has to keep its own.
   */
  handleFrame(data: AudioCueData, primaryCueType: string | null, strobeCueType: string | null): void
  /** Whether the last frame played, and whether it wants the lighting look suppressed for it. */
  getLastDispatchDecision(): { plays: boolean; suppress: boolean }
  /**
   * Whether the lighting plays the strobe the frame carries. Asked whether or not the look is
   * suppressed, because suppression covers the look only. Absent means the lighting strobe plays.
   */
  shouldPlayLightingStrobe?(): boolean
  /**
   * Whether to hold the lighting dark while the frame carries a strobe, read after
   * {@link handleFrame} so the answer can depend on whether the secondary's own strobe started.
   * Absent means the lighting stays visible.
   */
  shouldMuteLightingForStrobe?(): boolean
  /** Drop the running look, so silence does not leave the last frame held. */
  blank(): void
}
