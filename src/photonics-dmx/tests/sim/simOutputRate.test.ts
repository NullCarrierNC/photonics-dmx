import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { CueSimulator, type CueSimulatorOptions } from '../../sim/CueSimulator'
import {
  getDmxOutputRateHz,
  getDmxPublisherRateHz,
  setDmxPublisherRateHz,
  setWireOutputRateHz,
  shortestShownMs,
} from '../../controllers/outputPacing'
import { DMX_OUTPUT_REFRESH_RATE_HZ_MAX } from '../../../shared/dmxOutputRefresh'
import type { SimTimeline } from '../../sim/types'

// Each case loads every bundled library and runs virtual frames.
jest.setTimeout(60000)

const FRAME_STEP_MS = 10

/** How long the first strobe light's first flash stays lit, or null when it never goes dark. */
function firstLitMs(timeline: SimTimeline): number | null {
  const id = timeline.lightOrder.strobe[0]
  let litSince: number | null = null
  for (const sample of timeline.samples) {
    const light = sample.lights[id]
    const lit =
      !!light &&
      Math.max(light.red, light.green, light.blue) * (light.intensity / 255) * light.opacity > 0
    if (lit && litSince === null) litSince = sample.timeMs
    else if (!lit && litSince !== null) return sample.timeMs - litSince
  }
  return null
}

async function strobeFastestFirstLitMs(
  options: Partial<CueSimulatorOptions> = {},
): Promise<number | null> {
  const sim = await CueSimulator.create({
    library: 'rb3-stagekit',
    domain: 'rb3',
    frontCount: 2,
    backCount: 2,
    strobeCount: 2,
    bpm: 120,
    sampling: 'publish',
    frameStepMs: FRAME_STEP_MS,
    ...options,
  })
  try {
    sim.setCue('Strobe_Fastest')
    return firstLitMs(await sim.run(600))
  } finally {
    sim.dispose()
  }
}

describe('CueSimulator output rate', () => {
  afterEach(() => {
    setDmxPublisherRateHz(0)
    setWireOutputRateHz(0)
  })

  it('holds a strobe flash for the shortest the app shows at its default output rate', async () => {
    expect(await strobeFastestFirstLitMs()).toBeGreaterThanOrEqual(
      shortestShownMs(FRAME_STEP_MS, DMX_OUTPUT_REFRESH_RATE_HZ_MAX),
    )
  })

  it('sizes flashes to the output rate it is given', async () => {
    expect(await strobeFastestFirstLitMs({ outputRateHz: 20 })).toBeGreaterThanOrEqual(
      shortestShownMs(FRAME_STEP_MS, 20),
    )
  })

  it('sizes flashes to its own output rate over a wire rate recorded before it', async () => {
    setWireOutputRateHz(10)

    expect(await strobeFastestFirstLitMs()).toBeLessThan(shortestShownMs(FRAME_STEP_MS, 10))
  })

  it('leaves the wire output rate as it found it once disposed', async () => {
    setWireOutputRateHz(10)

    await strobeFastestFirstLitMs()

    expect(getDmxOutputRateHz()).toBe(10)
  })

  it('leaves the publisher rate as it found it once disposed', async () => {
    setDmxPublisherRateHz(30)

    await strobeFastestFirstLitMs()

    expect(getDmxPublisherRateHz()).toBe(30)
  })
})
