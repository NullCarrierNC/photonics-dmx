/**
 * Unit tests for SpectralFeatureExtractor.
 */

import {
  spectralCentroid,
  spectralFlatness,
  spectralRolloff,
  spectralCrest,
  hfc,
  spectralSpread,
  zeroCrossingRate,
  extractAll,
  extractBandFeatures,
} from '../../listeners/Audio/SpectralFeatureExtractor'
import { byteSpectrum, tones, TEST_BIN_SIZE, whiteNoise } from '../helpers/audioSignal'

const SAMPLE_RATE = 44100
const FFT_SIZE = 2048
const BIN_SIZE = SAMPLE_RATE / FFT_SIZE
const NYQUIST = SAMPLE_RATE / 2

/** A seeded noise-like byte spectrum, every bin between `lo` and `hi`. */
function noiseBytes(bins: number, lo: number, hi: number): Uint8Array {
  let seed = 7
  const out = new Uint8Array(bins)
  for (let i = 0; i < bins; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    out[i] = Math.round(lo + ((seed % 1000) / 999) * (hi - lo))
  }
  return out
}

/** The renderer's noise gate: every bin under `floor` reads 0. */
function gate(data: Uint8Array, floor: number): Uint8Array {
  return data.map((value) => (value >= floor ? value : 0))
}

/** Bytes falling from 200 to 80 across 1024 bins with a little ripple, the way music reads. */
function musicBytes(): Uint8Array {
  return Uint8Array.from({ length: 1024 }, (_, i) =>
    Math.round(200 - (120 * i) / 1023 + 4 * Math.sin(i * 2.3)),
  )
}

describe('SpectralFeatureExtractor', () => {
  describe('spectralCentroid', () => {
    it('returns 0 for silent spectrum', () => {
      const data = new Uint8Array(1024)
      expect(spectralCentroid(data, BIN_SIZE, NYQUIST)).toBe(0)
    })

    it('returns low value when energy is at low bins', () => {
      const data = new Uint8Array(1024)
      data[0] = 255
      data[1] = 255
      expect(spectralCentroid(data, BIN_SIZE, NYQUIST)).toBeLessThan(0.1)
    })

    it('returns higher value when energy is at high bins', () => {
      const data = new Uint8Array(1024)
      data[1000] = 255
      data[1001] = 255
      expect(spectralCentroid(data, BIN_SIZE, NYQUIST)).toBeGreaterThan(0.8)
    })

    it('reads a single bin at its analyser frequency', () => {
      const data = new Uint8Array(1024)
      data[100] = 255
      expect(spectralCentroid(data, BIN_SIZE, NYQUIST) * NYQUIST).toBeCloseTo(100 * BIN_SIZE, 6)
    })
  })

  describe('spectralFlatness', () => {
    it('returns high flatness (near 1) for flat spectrum', () => {
      const data = new Uint8Array(1024)
      for (let i = 0; i < 1024; i++) data[i] = 100
      expect(spectralFlatness(data)).toBeGreaterThan(0.9)
    })

    it('returns low flatness for single-peak spectrum', () => {
      const data = new Uint8Array(1024)
      data[50] = 255
      expect(spectralFlatness(data)).toBeLessThan(0.5)
    })

    it.each([1, 7, 50, 1024, 2048])('reads a silent %i-bin frame as 0', (bins) => {
      expect(spectralFlatness(new Uint8Array(bins))).toBe(0)
    })

    it('reads white noise as flatter than a pure tone', () => {
      const noise = spectralFlatness(byteSpectrum(whiteNoise()))
      const tone = spectralFlatness(byteSpectrum(tones([1000])))
      expect(noise - tone).toBeGreaterThan(0.5)
    })

    it('reads noise with some bins under the gate as noise', () => {
      const raw = noiseBytes(1024, 52, 68)
      expect(spectralFlatness(raw, gate(raw, 60))).toBeCloseTo(spectralFlatness(raw), 5)
      expect(spectralFlatness(raw, gate(raw, 60))).toBeGreaterThan(0.9)
    })

    it('reads noise around one level as noise-like', () => {
      const data = Uint8Array.from({ length: 1024 }, (_, i) => 150 + Math.round(5 * Math.sin(i)))
      expect(spectralFlatness(data)).toBeGreaterThan(0.5)
    })

    it('reads a tone 41 dB over a flat floor as tonal', () => {
      const data = new Uint8Array(1024).fill(90)
      data[100] = 240
      expect(spectralFlatness(data)).toBeLessThan(0.15)
    })

    it('reads a music-shaped spectrum, and a kick over it, below 0.35', () => {
      const music = musicBytes()
      const kick = music.slice()
      kick.set([215, 235, 245, 240, 225, 205], 2)
      expect(spectralFlatness(music)).toBeLessThan(0.35)
      expect(spectralFlatness(kick)).toBeLessThan(0.35)
    })

    it('decodes the bytes to power with the decibel range it is given', () => {
      const data = Uint8Array.from({ length: 1024 }, (_, i) => (i % 2 === 0 ? 50 : 70))
      const ratio = 10 ** ((20 * 80) / 255 / 10)
      const twoLevelFlatness = (2 * Math.sqrt(ratio)) / (1 + ratio)
      const decibels = { minDecibels: -100, maxDecibels: -20 }
      expect(spectralFlatness(data, data, decibels)).toBeCloseTo(twoLevelFlatness, 6)
    })

    it('reads a tone over a floor the gate silences as tonal', () => {
      const raw = byteSpectrum(tones([1000]), 0)
      expect(raw.some((value) => value > 0 && value < 60)).toBe(true)
      expect(spectralFlatness(raw, gate(raw, 60))).toBeLessThan(0.5)
    })

    it('reads a frame the gate silences as 0', () => {
      const raw = noiseBytes(1024, 20, 50)
      expect(spectralFlatness(raw, gate(raw, 60))).toBe(0)
    })
  })

  describe('spectralRolloff', () => {
    it('returns 0 for silent spectrum', () => {
      const data = new Uint8Array(1024)
      expect(spectralRolloff(data, BIN_SIZE, 0.85, NYQUIST)).toBe(0)
    })

    it('returns low value when energy is concentrated at low bins', () => {
      const data = new Uint8Array(1024)
      for (let i = 0; i < 10; i++) data[i] = 255
      expect(spectralRolloff(data, BIN_SIZE, 0.85, NYQUIST)).toBeLessThan(0.1)
    })

    it('reads a single bin at its analyser frequency', () => {
      const data = new Uint8Array(1024)
      data[100] = 255
      expect(spectralRolloff(data, BIN_SIZE, 0.85, NYQUIST) * NYQUIST).toBeCloseTo(
        100 * BIN_SIZE,
        6,
      )
    })
  })

  describe('spectralCrest', () => {
    it('returns 0 for silent spectrum', () => {
      const data = new Uint8Array(1024)
      expect(spectralCrest(data)).toBe(0)
    })

    it('reads 0 for a flat spectrum and 1 when one bin holds all the energy', () => {
      const flat = new Uint8Array(1024).fill(100)
      const single = new Uint8Array(1024)
      single[100] = 255
      expect(spectralCrest(flat)).toBeCloseTo(0, 10)
      expect(spectralCrest(single)).toBeCloseTo(1, 10)
    })

    it('reads a peaky spectrum above a flat one', () => {
      const flat = new Uint8Array(1024).fill(100)
      const peaky = new Uint8Array(1024).fill(10)
      peaky[100] = 255
      expect(spectralCrest(peaky)).toBeGreaterThan(spectralCrest(flat))
    })

    it('reads a pure tone as peakier than white noise', () => {
      const tone = spectralCrest(byteSpectrum(tones([1000])))
      const noise = spectralCrest(byteSpectrum(whiteNoise()))
      expect(tone - noise).toBeGreaterThan(0.5)
    })

    it('reads band crest higher for a tone in the band than for noise across it', () => {
      const band = (data: Uint8Array): number =>
        extractBandFeatures(
          data,
          TEST_BIN_SIZE,
          Math.floor(300 / TEST_BIN_SIZE),
          Math.ceil(3000 / TEST_BIN_SIZE),
          300,
          3000,
        ).crest
      expect(band(byteSpectrum(tones([1000])))).toBeGreaterThan(
        band(byteSpectrum(whiteNoise())) + 0.5,
      )
    })
  })

  describe('extractBandFeatures', () => {
    it('reads a hi-hat band with some bins under the gate as noise', () => {
      const startBin = Math.floor(6000 / TEST_BIN_SIZE)
      const endBin = Math.ceil(16000 / TEST_BIN_SIZE)
      const raw = new Uint8Array(endBin)
      raw.set(noiseBytes(endBin - startBin, 52, 68), startBin)
      const band = (data: Uint8Array, ungated?: Uint8Array) =>
        extractBandFeatures(data, TEST_BIN_SIZE, startBin, endBin, 6000, 16000, ungated).flatness

      expect(band(gate(raw, 60), raw)).toBeCloseTo(band(raw), 5)
      expect(band(gate(raw, 60), raw)).toBeGreaterThan(0.9)
    })

    it('places the band centroid at the analyser frequency of its bin', () => {
      const data = new Uint8Array(1024)
      data[100] = 255
      const { centroid } = extractBandFeatures(
        data,
        BIN_SIZE,
        90,
        110,
        90 * BIN_SIZE,
        110 * BIN_SIZE,
      )
      expect(centroid).toBeCloseTo(0.5, 6)
    })
  })

  describe('hfc', () => {
    it('returns 0 for silent spectrum', () => {
      const data = new Uint8Array(1024)
      expect(hfc(data)).toBe(0)
    })

    it('returns higher value when high bins have energy', () => {
      const low = new Uint8Array(1024)
      low[0] = 255
      const high = new Uint8Array(1024)
      high[500] = 255
      expect(hfc(high)).toBeGreaterThan(hfc(low))
    })
  })

  describe('spectralSpread', () => {
    it('returns 0 for single-bin spectrum', () => {
      const data = new Uint8Array(1024)
      data[100] = 255
      const centroidHz = spectralCentroid(data, BIN_SIZE, NYQUIST) * NYQUIST
      expect(spectralSpread(data, BIN_SIZE, centroidHz, NYQUIST)).toBeLessThan(0.01)
    })

    it('measures spread around the analyser frequency of each bin', () => {
      const data = new Uint8Array(1024)
      data[100] = 255
      expect(spectralSpread(data, BIN_SIZE, 100 * BIN_SIZE, NYQUIST)).toBe(0)
    })
  })

  describe('zeroCrossingRate', () => {
    it('returns 0 for DC signal', () => {
      const data = new Float32Array(100).fill(0.5)
      expect(zeroCrossingRate(data)).toBe(0)
    })

    it('returns high value for alternating sign', () => {
      const data = new Float32Array(100)
      for (let i = 0; i < 100; i++) data[i] = i % 2 === 0 ? 0.5 : -0.5
      expect(zeroCrossingRate(data)).toBeGreaterThan(0.9)
    })
  })

  describe('extractAll', () => {
    it('returns all features in 0–1 range', () => {
      const freq = new Uint8Array(1024)
      for (let i = 0; i < 200; i++) freq[i] = 50 + Math.floor(Math.random() * 100)
      const time = new Float32Array(2048)
      for (let i = 0; i < 2048; i++) time[i] = (Math.random() - 0.5) * 2
      const out = extractAll(freq, time, BIN_SIZE, SAMPLE_RATE)
      expect(out.spectralCentroid).toBeGreaterThanOrEqual(0)
      expect(out.spectralCentroid).toBeLessThanOrEqual(1)
      expect(out.spectralFlatness).toBeGreaterThanOrEqual(0)
      expect(out.spectralFlatness).toBeLessThanOrEqual(1)
      expect(out.spectralRolloff).toBeGreaterThanOrEqual(0)
      expect(out.spectralRolloff).toBeLessThanOrEqual(1)
      expect(out.spectralCrest).toBeGreaterThanOrEqual(0)
      expect(out.spectralSpread).toBeGreaterThanOrEqual(0)
      expect(out.hfcOnset).toBeGreaterThanOrEqual(0)
      expect(out.hfcOnset).toBeLessThanOrEqual(1)
      expect(out.zeroCrossingRate).toBeGreaterThanOrEqual(0)
      expect(out.zeroCrossingRate).toBeLessThanOrEqual(1)
    })

    it('reads flatness from the ungated spectrum', () => {
      const raw = noiseBytes(1024, 50, 200)
      const out = extractAll(gate(raw, 60), null, BIN_SIZE, SAMPLE_RATE, raw)
      expect(out.spectralFlatness).toBeCloseTo(spectralFlatness(raw), 5)
    })

    it('handles null time domain', () => {
      const freq = new Uint8Array(1024)
      freq[10] = 255
      const out = extractAll(freq, null, BIN_SIZE, SAMPLE_RATE)
      expect(out.zeroCrossingRate).toBe(0)
      expect(out.spectralCentroid).toBeGreaterThan(0)
    })
  })
})
