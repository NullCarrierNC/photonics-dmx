/**
 * How long a look an audio frame submits holds, so the light keeps it until the next frame
 * replaces it.
 */

/** The longest a per-frame look holds, and how long one holds before the frame gaps are known. */
const MAX_FRAME_HOLD_MS = 100

/**
 * The hold for a look submitted `gapMs` after the previous frame, which came `previousGapMs` after
 * the one before. It covers the longer of the two gaps, so a burst of frames does not shorten it,
 * and one sequencer frame more, for a frame that arrives late.
 */
export function frameHoldMs(
  gapMs: number | undefined,
  previousGapMs: number | undefined,
  sequencerFrameMs: number,
): number {
  if (gapMs === undefined || previousGapMs === undefined) return MAX_FRAME_HOLD_MS
  return Math.min(MAX_FRAME_HOLD_MS, Math.max(gapMs, previousGapMs) + sequencerFrameMs)
}
