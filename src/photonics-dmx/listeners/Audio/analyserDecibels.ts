/** The decibel span an analyser maps its frequency bytes 0-255 onto. */
export interface DecibelRange {
  minDecibels: number
  maxDecibels: number
}

/** The Web Audio AnalyserNode's own default range. */
export const ANALYSER_DEFAULT_DECIBELS: DecibelRange = { minDecibels: -100, maxDecibels: -30 }

/** The linear power an analyser frequency byte stands for over `decibels`. */
export function bytePower(byte: number, decibels: DecibelRange): number {
  const { minDecibels, maxDecibels } = decibels
  return 10 ** ((minDecibels + ((maxDecibels - minDecibels) / 255) * byte) / 10)
}
