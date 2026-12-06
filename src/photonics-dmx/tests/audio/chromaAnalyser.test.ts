/**
 * Unit tests for ChromaAnalyser.
 */

import { computeChromagram } from '../../listeners/Audio/ChromaAnalyser'
import { byteSpectrum, harmonicNote } from '../helpers/audioSignal'

const A4_HZ = 440
const SAMPLE_RATE = 44100
const FFT_SIZE = 2048
const BIN_SIZE = SAMPLE_RATE / FFT_SIZE

const noteHz = (midi: number): number => A4_HZ * 2 ** ((midi - 69) / 12)

describe('ChromaAnalyser', () => {
  it('returns 12 values', () => {
    const data = new Uint8Array(1024)
    data[100] = 255
    const chroma = computeChromagram(data, BIN_SIZE)
    expect(chroma.length).toBe(12)
  })

  it('normalises so max is 1', () => {
    const data = new Uint8Array(1024)
    for (let i = 0; i < 1024; i++) data[i] = 100
    const chroma = computeChromagram(data, BIN_SIZE)
    const max = Math.max(...chroma)
    expect(max).toBe(1)
  })

  it('lights up pitch class for single frequency (A4)', () => {
    const data = new Uint8Array(1024)
    const binForA4 = Math.round(A4_HZ / BIN_SIZE)
    data[binForA4] = 255
    const chroma = computeChromagram(data, BIN_SIZE)
    expect(chroma[9]).toBeGreaterThan(0)
    expect(chroma[9]).toBe(1)
  })

  it('weighs each bin by the power its byte stands for', () => {
    const data = new Uint8Array(1024)
    data[Math.round(440 / BIN_SIZE)] = 255
    for (const hz of [261.63, 523.25, 1046.5]) data[Math.round(hz / BIN_SIZE)] = 230
    const chroma = computeChromagram(data, BIN_SIZE)
    expect(chroma[9]).toBe(1)
    expect(chroma[0]).toBeLessThan(1)
  })

  describe.each([44100, 48000])('at a %i Hz analyser', (sampleRate) => {
    const binSize = sampleRate / 4096
    // Above this, the bin nearest a tone is centred within half a semitone of it.
    const resolvableHz = binSize / (2 * (2 ** (1 / 24) - 1))
    const notes = Array.from({ length: 45 }, (_, i) => 40 + i).filter(
      (midi) => noteHz(midi) >= resolvableHz,
    )

    it.each(notes)('labels MIDI note %i from the bin a tone peaks in', (midi) => {
      const data = new Uint8Array(2048)
      data[Math.round(noteHz(midi) / binSize)] = 255
      const chroma = computeChromagram(data, binSize)
      expect(chroma.indexOf(1)).toBe(midi % 12)
    })

    it.each(notes)('labels MIDI note %i played with harmonics', (midi) => {
      const chroma = computeChromagram(
        byteSpectrum(harmonicNote(noteHz(midi), sampleRate)),
        binSize,
      )
      expect(chroma.indexOf(1)).toBe(midi % 12)
    })
  })

  it('ignores bin 0 (below 20 Hz)', () => {
    const data = new Uint8Array(1024)
    data[0] = 255
    const chroma = computeChromagram(data, BIN_SIZE)
    expect(chroma.every((c) => c === 0)).toBe(true)
  })
})
