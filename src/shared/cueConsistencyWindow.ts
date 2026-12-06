/**
 * The window a cue called again after another cue reuses its last group in, in milliseconds.
 *
 * A held cue keeps its group whatever the window. 0 rolls a new group every time a cue comes back,
 * and the ceiling is five minutes.
 */

export const CUE_CONSISTENCY_WINDOW_MS_MIN = 0
export const CUE_CONSISTENCY_WINDOW_MS_MAX = 300000
export const CUE_CONSISTENCY_WINDOW_MS_DEFAULT = 2500

/** Brings a typed or stored window into range. */
export function clampCueConsistencyWindowMs(ms: number): number {
  return Math.round(
    Math.max(CUE_CONSISTENCY_WINDOW_MS_MIN, Math.min(CUE_CONSISTENCY_WINDOW_MS_MAX, ms)),
  )
}

/** Whether a stored value is a window in range. */
export function isCueConsistencyWindowMs(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    value >= CUE_CONSISTENCY_WINDOW_MS_MIN &&
    value <= CUE_CONSISTENCY_WINDOW_MS_MAX
  )
}
