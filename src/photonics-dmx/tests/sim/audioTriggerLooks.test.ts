import { describe, expect, it, jest } from '@jest/globals'
import { CueSimulator } from '../../sim/CueSimulator'
import type { SimTimeline } from '../../sim/types'

/* eslint-disable @typescript-eslint/no-require-imports */
const { SCENARIOS, SIMULATOR_OPTIONS, seededRandom } = require('../../../../tools/cueSimCore.cjs')
/* eslint-enable @typescript-eslint/no-require-imports */

// Loading a library is over the 5s default on a slower CI runner.
jest.setTimeout(30000)

/** Each moment a light goes dark between two lit frames less than `withinMs` apart. */
function briefDrops(timeline: SimTimeline, withinMs: number): string[] {
  const ring = [...timeline.lightOrder.front, ...timeline.lightOrder.back]
  return ring.flatMap((id) => {
    const levels = timeline.samples.map((s) => [s.timeMs, s.lights[id]?.intensity ?? 0] as const)
    return levels.flatMap(([at, level], i) => {
      if (level > 0 || i === 0 || levels[i - 1][1] === 0) return []
      const relit = levels.slice(i + 1).find(([later, l]) => l > 0 && later - at < withinMs)
      return relit ? [`${id} dark at ${at} ms`] : []
    })
  })
}

describe('a bundled audio trigger look held through each frame', () => {
  it.each([
    ['audio-rock', 'audio-rock-kick-snare'],
    ['audio-70s-light-organs', 'audio-70s-three-band'],
    ['audio-disco', 'audio-disco-funky-bass'],
  ])('%s %s never goes dark between two frames', async (library, cue) => {
    const random = jest
      .spyOn(Math, 'random')
      .mockImplementation(seededRandom(`audio__${library}__${cue}`))
    const sim = await CueSimulator.create({ library, domain: 'audio', ...SIMULATOR_OPTIONS })
    try {
      sim.setCue(cue)
      sim.loadScenario(SCENARIOS.audio)
      const timeline = await sim.run(4000)
      expect(briefDrops(timeline, 40)).toEqual([])
    } finally {
      sim.dispose()
      random.mockRestore()
    }
  })
})
