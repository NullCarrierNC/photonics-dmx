/**
 * In-memory test signals and the byte spectrum an AnalyserNode reports for them: a Blackman
 * window, magnitude over N, and decibels from -100 to -30 mapped onto 0-255, then the capture's
 * noise gate.
 */

const TEST_SAMPLE_RATE = 48000
const TEST_FFT_SIZE = 4096
export const TEST_BIN_SIZE = TEST_SAMPLE_RATE / TEST_FFT_SIZE

const MIN_DB = -100
const MAX_DB = -30
const NOISE_FLOOR = 60

/** A sine at `hz`, or the sum of several, each at `amplitude` (full scale is 1). */
export function tones(hz: number[], amplitude = 1 / hz.length): Float32Array {
  const samples = new Float32Array(TEST_FFT_SIZE)
  for (const f of hz) {
    for (let n = 0; n < TEST_FFT_SIZE; n++) {
      samples[n] += amplitude * Math.sin((2 * Math.PI * f * n) / TEST_SAMPLE_RATE)
    }
  }
  return samples
}

/**
 * A note at `hz` with its first `harmonics` partials, partial n at `amplitude / n`, sampled at
 * `sampleRate` over one analyser frame.
 */
export function harmonicNote(
  hz: number,
  sampleRate: number,
  amplitude = 0.02,
  harmonics = 6,
): Float32Array {
  const samples = new Float32Array(TEST_FFT_SIZE)
  for (let partial = 1; partial <= harmonics && hz * partial < sampleRate / 2; partial++) {
    for (let n = 0; n < TEST_FFT_SIZE; n++) {
      samples[n] += (amplitude / partial) * Math.sin((2 * Math.PI * hz * partial * n) / sampleRate)
    }
  }
  return samples
}

/** Uniform white noise from a fixed seed, so every run sees the same samples. */
export function whiteNoise(amplitude = 0.5, seed = 1): Float32Array {
  let state = seed >>> 0
  const samples = new Float32Array(TEST_FFT_SIZE)
  for (let n = 0; n < TEST_FFT_SIZE; n++) {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    const unit = ((t ^ (t >>> 14)) >>> 0) / 4294967296
    samples[n] = amplitude * (unit * 2 - 1)
  }
  return samples
}

/** In-place radix-2 FFT over `re` and `im`, whose length is a power of two. */
function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      ;[re[i], re[j]] = [re[j]!, re[i]!]
      ;[im[i], im[j]] = [im[j]!, im[i]!]
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const step = (-2 * Math.PI) / size
    for (let start = 0; start < n; start += size) {
      for (let k = 0; k < size / 2; k++) {
        const wr = Math.cos(step * k)
        const wi = Math.sin(step * k)
        const a = start + k
        const b = a + size / 2
        const tr = re[b]! * wr - im[b]! * wi
        const ti = re[b]! * wi + im[b]! * wr
        re[b] = re[a]! - tr
        im[b] = im[a]! - ti
        re[a] = re[a]! + tr
        im[a] = im[a]! + ti
      }
    }
  }
}

/**
 * The byte spectrum the capture hands the analysers for `samples`, gated at `noiseFloor` (the
 * capture's own floor unless given).
 */
export function byteSpectrum(samples: Float32Array, noiseFloor = NOISE_FLOOR): Uint8Array {
  const n = samples.length
  const re = new Float64Array(n)
  const im = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const x = i / n
    const window = 0.42 - 0.5 * Math.cos(2 * Math.PI * x) + 0.08 * Math.cos(4 * Math.PI * x)
    re[i] = samples[i]! * window
  }
  fft(re, im)
  const bytes = new Uint8Array(n / 2)
  for (let k = 0; k < n / 2; k++) {
    const magnitude = Math.hypot(re[k]!, im[k]!) / n
    const db = magnitude > 0 ? 20 * Math.log10(magnitude) : -Infinity
    const scaled = Math.floor((255 / (MAX_DB - MIN_DB)) * (db - MIN_DB))
    const byte = Math.max(0, Math.min(255, scaled))
    bytes[k] = byte >= noiseFloor ? byte : 0
  }
  return bytes
}
