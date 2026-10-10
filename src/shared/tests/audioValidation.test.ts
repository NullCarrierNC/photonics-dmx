import { describe, expect, it } from '@jest/globals'
import { validateAudioConfigPayload } from '../audioValidation'

describe('validateAudioConfigPayload', () => {
  const validBeatDetection = { threshold: 0.3, decayRate: 0.8, minInterval: 100 }
  const validSmoothing = { enabled: true, alpha: 0.7 }
  const validIdleDetection = {
    enabled: true,
    thresholdPct: 20,
    minIdleSeconds: 5,
    resumeSeconds: 3,
    idleColor: 'blue',
    idleBrightness: 'low',
  }

  it('accepts a valid partial scalar update', () => {
    const result = validateAudioConfigPayload({ sensitivity: 2.5 })
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.value.sensitivity).toBe(2.5)
  })

  it.each([null, []])('rejects the non-object payload %p', (payload) => {
    expect(validateAudioConfigPayload(payload).ok).toBe(false)
  })

  // The strobe threshold is a 0-1 fraction and the strobe probability a 0-100 percentage.
  it.each([
    ['strobeTriggerThreshold', 0.5],
    ['strobeProbability', 60],
  ])('accepts an in-range %s of %p', (key, value) => {
    expect(validateAudioConfigPayload({ [key]: value }).ok).toBe(true)
  })

  it.each([
    ['sensitivity', 0.05],
    ['noiseFloor', 256],
    ['strobeTriggerThreshold', 1.5],
    ['strobeProbability', 101],
  ])('rejects an out-of-range %s of %p', (key, value) => {
    expect(validateAudioConfigPayload({ [key]: value }).ok).toBe(false)
  })

  it.each([4096, 32, 32768])('accepts the power-of-two fftSize %p', (fftSize) => {
    expect(validateAudioConfigPayload({ fftSize }).ok).toBe(true)
  })

  it.each([
    ['not a power of two', 999],
    ['fractional, without rounding it', 4095.6],
    ['a numeric string', '4096'],
  ])('rejects an fftSize that is %s', (_label, fftSize) => {
    expect(validateAudioConfigPayload({ fftSize }).ok).toBe(false)
  })

  it('accepts an explicit deviceId clear for the system default', () => {
    const result = validateAudioConfigPayload({ deviceId: undefined })
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.value.deviceId).toBeUndefined()
  })

  it.each([
    ['a non-string deviceId', 42],
    // The UI represents the default device as undefined, so '' is never a real selection.
    ['an empty deviceId', ''],
  ])('rejects %s when provided', (_label, deviceId) => {
    expect(validateAudioConfigPayload({ deviceId }).ok).toBe(false)
  })

  it.each([{ enabled: true }, { linearResponse: false }, { strobeEnabled: true }])(
    'accepts the boolean flag %p',
    (payload) => {
      expect(validateAudioConfigPayload(payload).ok).toBe(true)
    },
  )

  it('rejects a non-boolean flag', () => {
    expect(validateAudioConfigPayload({ strobeEnabled: 'yes' }).ok).toBe(false)
  })

  describe('bands', () => {
    const band = (i: number, overrides: Record<string, unknown> = {}) => ({
      id: `band-${i}`,
      name: `Band ${i}`,
      minHz: 20 + i * 100,
      maxHz: 100 + i * 100,
      gain: 1,
      ...overrides,
    })
    const eightBands = (overrides: Record<string, unknown> = {}, at = 0) =>
      Array.from({ length: 8 }, (_, i) => (i === at ? band(i, overrides) : band(i)))

    it('accepts a complete set of eight bands', () => {
      const result = validateAudioConfigPayload({ bands: eightBands() })
      expect(result.ok).toBe(true)
      if (result.ok) expect(result.value.bands).toHaveLength(8)
    })

    it.each([
      ['a non-array', 'nope'],
      ['a set of seven bands', eightBands().slice(0, 7)],
    ])('rejects %s in place of exactly eight bands', (_label, bands) => {
      expect(validateAudioConfigPayload({ bands }).ok).toBe(false)
    })

    it.each([
      ['an empty id', { id: '' }],
      ['an empty name', { name: '' }],
      ['a minHz below range', { minHz: 10 }],
      ['a maxHz above range', { maxHz: 20001 }],
      ['inverted frequency bounds', { minHz: 500, maxHz: 400 }],
    ])('rejects a band member with %s', (_label, overrides) => {
      expect(validateAudioConfigPayload({ bands: eightBands(overrides) }).ok).toBe(false)
    })
  })

  it.each([
    ['beatDetection', validBeatDetection],
    ['smoothing', validSmoothing],
    ['idleDetection', validIdleDetection],
  ])('accepts a complete %s object', (key, value) => {
    expect(validateAudioConfigPayload({ [key]: value }).ok).toBe(true)
  })

  it.each([
    ['beatDetection', {}],
    ['beatDetection', { threshold: 2 }],
    ['smoothing', { enabled: true }],
    ['idleDetection', { enabled: true }],
  ])('rejects an incomplete %s object %p', (key, value) => {
    expect(validateAudioConfigPayload({ [key]: value }).ok).toBe(false)
  })

  it('rejects payloads with no recognised keys', () => {
    expect(validateAudioConfigPayload({ bogus: true }).ok).toBe(false)
  })
})
