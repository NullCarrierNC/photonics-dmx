import { describe, expect, it, jest } from '@jest/globals'
import { CueSimulator } from '../../sim/CueSimulator'

// Loads a cue library and runs many virtual frames, over the 5s default on a slower CI runner.
jest.setTimeout(30000)

/** A bloom peaks at 200, and one restarted mid-fade rises from under 100. */
const BLOOM_LEVEL = 150

/** How many times the first front light rises into a bloom with keyframes at `keyframesAt`. */
async function blooms(keyframesAt: number[]): Promise<number> {
  const sim = await CueSimulator.create({
    library: 'yarg-fade',
    frontCount: 4,
    backCount: 4,
    bpm: 0,
    sampleIntervalMs: 10,
  })
  try {
    sim.setCue('Stomp')
    sim.loadScenario(keyframesAt.map((at) => ({ at, event: 'keyframe-next' })))
    const timeline = await sim.run(Math.max(...keyframesAt) + 600)
    const id = timeline.lightOrder.front[0]
    let level = 0
    let rises = 0
    for (const sample of timeline.samples) {
      const light = sample.lights[id]
      if (light === undefined) continue
      const next = light ? light.red * (light.intensity / 255) * light.opacity : 0
      if (level < BLOOM_LEVEL && next >= BLOOM_LEVEL) rises++
      level = next
    }
    return rises
  } finally {
    sim.dispose()
  }
}

describe('Fade Based Stomp', () => {
  it('blooms on a keyframe in its first frame', async () => {
    expect(await blooms([0])).toBe(1)
  })

  it('blooms on each keyframe that lands while the last bloom is fading', async () => {
    expect(await blooms([0, 250, 500, 750])).toBe(4)
  })
})
