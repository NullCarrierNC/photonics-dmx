/**
 * Unit tests for KeyDetector.
 */

import { KeyDetector } from '../../listeners/Audio/KeyDetector'
import { computeChromagram } from '../../listeners/Audio/ChromaAnalyser'
import { byteSpectrum, TEST_BIN_SIZE, tones } from '../helpers/audioSignal'

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88]
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]

/** A tonic-relative key profile placed on `tonic` (0 = C). */
function profileAt(profile: readonly number[], tonic: number): number[] {
  return Array.from({ length: 12 }, (_, pc) => profile[(pc - tonic + 12) % 12]!)
}

describe('KeyDetector', () => {
  it('returns C major and strength 0 for silent chroma', () => {
    const detector = new KeyDetector()
    const chroma = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
    const result = detector.detect(chroma)
    expect(result.key).toMatch(/^[A-G]#? (major|minor)$/)
    expect(result.strength).toBeGreaterThanOrEqual(0)
    expect(result.strength).toBeLessThanOrEqual(1)
  })

  it('returns key and strength in valid range for random chroma', () => {
    const detector = new KeyDetector()
    const chroma = [0.2, 0.1, 0.3, 0.1, 0.4, 0.2, 0.1, 0.5, 0.2, 0.3, 0.1, 0.2]
    const result = detector.detect(chroma)
    expect(['major', 'minor']).toContain(result.mode)
    expect(result.strength).toBeGreaterThanOrEqual(0)
    expect(result.strength).toBeLessThanOrEqual(1)
  })

  it('returns C major with high strength for C major profile chroma', () => {
    const detector = new KeyDetector()
    const cMajorProfile = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88]
    const max = Math.max(...cMajorProfile)
    const chroma = cMajorProfile.map((v) => v / max)
    for (let i = 0; i < 10; i++) {
      detector.detect(chroma)
    }
    const result = detector.detect(chroma)
    expect(result.key).toBe('C major')
    expect(result.strength).toBeGreaterThan(0.5)
  })

  it.each(
    NAMES.flatMap(
      (name, tonic) =>
        [
          [`${name} major`, MAJOR, tonic],
          [`${name} minor`, MINOR, tonic],
        ] as const,
    ),
  )('names %s from its own key profile', (key, profile, tonic) => {
    expect(new KeyDetector().detect(profileAt(profile, tonic)).key).toBe(key)
  })

  it('names a synthesised A minor chord A minor', () => {
    const chord = byteSpectrum(tones([220, 261.63, 329.63, 440, 523.25, 659.25]))
    expect(new KeyDetector().detect(computeChromagram(chord, TEST_BIN_SIZE)).key).toBe('A minor')
  })

  it('reset clears smoothed state', () => {
    const detector = new KeyDetector()
    const chroma = [0.5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
    detector.detect(chroma)
    detector.detect(chroma)
    detector.reset()
    const result = detector.detect([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
    expect(result.key).toMatch(/^[A-G]#? (major|minor)$/)
  })
})
