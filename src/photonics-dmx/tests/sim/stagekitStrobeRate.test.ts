import { describe, expect, it, jest } from '@jest/globals'
import { CueSimulator } from '../../sim/CueSimulator'

// Each case loads the library twice and runs seconds of virtual frames.
jest.setTimeout(60000)

/** The note value each yarg-stagekit strobe holds lit, then dark. */
const NOTE_VALUE = { Strobe_Fast: 32, Strobe_Fastest: 64 } as const

type FastStrobe = keyof typeof NOTE_VALUE

const MEASURE_FROM_MS = 1200
const MEASURE_TO_MS = 3200

/**
 * The fewest flashes a second a strobe held at the shortest flash shows over the measured span,
 * a little under the 16.5 it shows, so a strobe that goes dark or slows to a longer note fails.
 */
const MIN_CAPPED_RATE = 15

/** The flash rate a strobe asks for at this tempo, in flashes per second. */
function askedRate(cue: FastStrobe, bpm: number): number {
  const noteMs = ((60000 / bpm) * 4) / NOTE_VALUE[cue]
  return 1000 / (2 * noteMs)
}

/** Flashes per second that hold white on a strobe light for at least one 10 ms frame. */
async function visibleFlashRate(
  cue: FastStrobe,
  bpm: number,
  frameRateHz: number,
): Promise<number> {
  const sim = await CueSimulator.create({
    library: 'yarg-stagekit',
    frontCount: 2,
    backCount: 2,
    strobeCount: 2,
    bpm,
    frameRateHz,
    sampling: 'publish',
  })
  try {
    sim.setCue('Default')
    sim.schedule({ at: 200, secondary: cue })
    const timeline = await sim.run(MEASURE_TO_MS)
    const id = timeline.lightOrder.strobe[0]
    let flashes = 0
    let litSince: number | null = null
    for (const sample of timeline.samples) {
      const light = sample.lights[id]
      const white = !!light && light.red * (light.intensity / 255) * light.opacity > 127
      if (white && litSince === null) {
        litSince = sample.timeMs
      } else if (!white && litSince !== null) {
        if (litSince >= MEASURE_FROM_MS && sample.timeMs - litSince >= 10) flashes++
        litSince = null
      }
    }
    return flashes / ((MEASURE_TO_MS - MEASURE_FROM_MS) / 1000)
  } finally {
    sim.dispose()
  }
}

describe('yarg-stagekit fast strobes', () => {
  it.each([
    [90, 30],
    [90, 90],
  ])('flashes Fastest faster than Fast at %i BPM, %i Hz frames', async (bpm, frameRateHz) => {
    const fast = await visibleFlashRate('Strobe_Fast', bpm, frameRateHz)
    const fastest = await visibleFlashRate('Strobe_Fastest', bpm, frameRateHz)

    expect(fastest).toBeGreaterThan(fast)
    expect(fastest).toBeLessThanOrEqual(askedRate('Strobe_Fastest', bpm))
  })

  it.each([
    [200, 30],
    [200, 90],
    [240, 30],
    [240, 90],
  ])(
    'flashes neither past its asked rate, Fastest never slower, at %i BPM, %i Hz frames',
    async (bpm, frameRateHz) => {
      const fast = await visibleFlashRate('Strobe_Fast', bpm, frameRateHz)
      const fastest = await visibleFlashRate('Strobe_Fastest', bpm, frameRateHz)

      expect(fastest).toBeGreaterThanOrEqual(fast)
      expect(fast).toBeLessThanOrEqual(askedRate('Strobe_Fast', bpm))
      expect(fastest).toBeLessThanOrEqual(askedRate('Strobe_Fastest', bpm))
      // Fastest asks for more than the shortest flash allows, which holds it at 16.5 a second here.
      // Fast runs near its asked rate, whole frames apart.
      expect(fast).toBeGreaterThanOrEqual(0.9 * askedRate('Strobe_Fast', bpm))
      expect(fastest).toBeGreaterThanOrEqual(MIN_CAPPED_RATE)
    },
  )
})
