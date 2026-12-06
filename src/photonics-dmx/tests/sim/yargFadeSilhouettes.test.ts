import { describe, expect, it, jest } from '@jest/globals'
import { CueSimulator } from '../../sim/CueSimulator'

// Loads a cue library and runs many virtual frames, over the 5s default on a slower CI runner.
jest.setTimeout(30000)

/** The breath rises to 200 and rests at 40. */
const BREATH_TOP = 150

/** The brightest green each light of each row reaches over one breath in and out. */
async function greenPeaks(
  frontCount: number,
  backCount: number,
): Promise<{ front: number[]; back: number[] }> {
  const sim = await CueSimulator.create({
    library: 'yarg-fade',
    frontCount,
    backCount,
    bpm: 0,
    sampleIntervalMs: 50,
  })
  try {
    sim.setCue('Silhouettes')
    const timeline = await sim.run(2600)
    const peak = (id: string): number =>
      Math.max(
        ...timeline.samples.map((sample) => {
          const light = sample.lights[id]
          return light ? light.green * (light.intensity / 255) * light.opacity : 0
        }),
      )
    return {
      front: timeline.lightOrder.front.map(peak),
      back: timeline.lightOrder.back.map(peak),
    }
  } finally {
    sim.dispose()
  }
}

describe('Fade Based Silhouettes', () => {
  it('keeps the front dark and breathes the back row green', async () => {
    const { front, back } = await greenPeaks(4, 4)
    expect(front).toEqual([0, 0, 0, 0])
    expect(back).toHaveLength(4)
    for (const level of back) expect(level).toBeGreaterThan(BREATH_TOP)
  })

  it('breathes the front row green on a rig with no back row', async () => {
    const { front, back } = await greenPeaks(5, 0)
    expect(back).toEqual([])
    expect(front).toHaveLength(5)
    for (const level of front) expect(level).toBeGreaterThan(BREATH_TOP)
  })
})
