import type { RGBIO } from '../../types'

/** The most any colour channel moves between two neighbouring frames. */
export function largestFrameJump(frames: RGBIO[]): number {
  const channels = (state: RGBIO): number[] => [state.red, state.green, state.blue, state.intensity]
  let largest = 0
  frames.slice(1).forEach((frame, index) => {
    const before = channels(frames[index])
    channels(frame).forEach((value, i) => {
      largest = Math.max(largest, Math.abs(value - before[i]))
    })
  })
  return largest
}
