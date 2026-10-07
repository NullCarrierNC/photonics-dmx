/**
 * Chromagram: fold the power spectrum an analyser's frequency bytes stand for into 12 pitch classes
 * (C, C#, …, B). Uses A4 = 440 Hz as reference. Each bin adds its power to the pitch class given by
 * round(12 * log2(freq / refFreq)) mod 12.
 */

import { ANALYSER_DEFAULT_DECIBELS, bytePower, type DecibelRange } from './analyserDecibels'
import { binFrequencyHz } from './binFrequency'

const A4_HZ = 440

/**
 * Compute the 12-dimensional chromagram of an analyser frame.
 * @param frequencyData - the analyser's frequency bytes (0-255), 0 where the noise gate silenced
 * @param binSize - frequency resolution in Hz (sampleRate / fftSize)
 * @param decibels - the analyser's decibel range for the bytes
 * @returns Array of 12 values (C=0, C#=1, …, B=11), normalised so max is 1
 */
export function computeChromagram(
  frequencyData: Uint8Array | number[],
  binSize: number,
  decibels: DecibelRange = ANALYSER_DEFAULT_DECIBELS,
): number[] {
  const chroma = new Array<number>(12).fill(0)
  const len = frequencyData.length
  for (let i = 0; i < len; i++) {
    const byte = frequencyData[i] ?? 0
    if (byte <= 0) continue
    const freqHz = binFrequencyHz(i, binSize)
    if (freqHz < 20) continue
    const semitonesFromA4 = 12 * Math.log2(freqHz / A4_HZ)
    const pitchClass = (((Math.round(semitonesFromA4) + 9) % 12) + 12) % 12
    chroma[pitchClass] += bytePower(byte, decibels)
  }
  const max = Math.max(...chroma)
  return max > 0 ? chroma.map((c) => c / max) : chroma
}
