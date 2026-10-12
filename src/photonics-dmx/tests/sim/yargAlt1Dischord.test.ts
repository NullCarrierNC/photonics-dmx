import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals'
import { CueSimulator } from '../../sim/CueSimulator'
import type { SimTimeline } from '../../sim/types'
import { alt1DataDir } from '../helpers/retiredLibraries'

// Loading the library is over the 5s default on a slower CI runner.
jest.setTimeout(30000)

const BUNDLED_EFFECTS = path.resolve(__dirname, '../../../../resources/defaults/node-data/effects')
const RELEASED_ALT1 = path.resolve(__dirname, '../historical/v0.7.0-alpha.7/yarg-alt1.json')

/**
 * The blue lights at the first sample past 50 ms of Dischord at a Small venue, on a rig of `count`
 * front and `count` back lights.
 */
async function openingBlue(library: string, count: number, baseDir?: string): Promise<string[]> {
  // A Small venue runs no dual-mode rotation, whose solid white would read as blue here.
  const sim = await CueSimulator.create({
    library,
    baseDir,
    frontCount: count,
    backCount: count,
    bpm: 120,
    venue: 'Small',
  })
  try {
    sim.setCue('Dischord')
    const timeline = await sim.run(100)

    const opening = timeline.samples.find((sample) => sample.timeMs >= 50)!
    const ring = [...timeline.lightOrder.front, ...timeline.lightOrder.back]
    return ring.filter((id) => (opening.lights[id]?.blue ?? 0) > 0)
  } finally {
    sim.dispose()
  }
}

describe('yarg-alt1 Dischord', () => {
  let alt1: ReturnType<typeof alt1DataDir>
  beforeAll(() => {
    alt1 = alt1DataDir()
  })
  afterAll(() => alt1.dispose())

  it.each([
    [1, [1]],
    [2, [2]],
    [3, [2]],
    [4, [2, 3]],
    [5, [3, 4]],
    [6, [3, 4]],
    [7, [3, 4, 5]],
    [8, [4, 5, 6]],
    [9, [4, 5, 6]],
  ])(
    'opens with the middle third of the front and of the back lights in blue on %i-light groups',
    async (count, middle) => {
      expect(await openingBlue('yarg-alt1', count, alt1.baseDir)).toEqual([
        ...middle.map((position) => `front-${position}`),
        ...middle.map((position) => `back-${count + position}`),
      ])
    },
  )

  it('opens the same way from a user copy of the v0.7.0 release file', async () => {
    const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dischord-user-copy-'))
    try {
      fs.cpSync(BUNDLED_EFFECTS, path.join(baseDir, 'node-data', 'effects'), { recursive: true })
      const cuesDir = path.join(baseDir, 'node-data', 'cues', 'yarg')
      fs.mkdirSync(cuesDir, { recursive: true })
      fs.copyFileSync(RELEASED_ALT1, path.join(cuesDir, 'my-alt1.json'))

      expect(await openingBlue('my-alt1', 4, baseDir)).toEqual([
        'front-2',
        'front-3',
        'back-6',
        'back-7',
      ])
    } finally {
      fs.rmSync(baseDir, { recursive: true, force: true })
    }
  })

  it('fades the red drum flash into the look below it without dipping under either', async () => {
    const play = async (hits: number[]): Promise<SimTimeline> => {
      const sim = await CueSimulator.create({
        library: 'yarg-alt1',
        baseDir: alt1.baseDir,
        frontCount: 4,
        backCount: 4,
        bpm: 120,
        venue: 'Small',
        sampling: 'publish',
      })
      try {
        sim.setCue('Dischord')
        for (const at of hits) sim.schedule({ at, event: 'drum-red' })
        return await sim.run(1500)
      } finally {
        sim.dispose()
      }
    }
    const levelAt = (timeline: SimTimeline, id: string, timeMs: number): number =>
      timeline.samples.filter((sample) => sample.timeMs <= timeMs).at(-1)?.lights[id]?.intensity ??
      0
    const base = await play([])
    const flashed = await play([1000])
    const ring = [...base.lightOrder.front, ...base.lightOrder.back]
    expect(ring.some((id) => levelAt(base, id, 1200) > 0)).toBe(true)
    const dips = flashed.samples
      .filter((sample) => sample.timeMs > 1120)
      .flatMap((sample) =>
        ring.flatMap((id) => {
          const level = sample.lights[id]?.intensity ?? 0
          const floor = Math.min(levelAt(flashed, id, 1100), levelAt(base, id, sample.timeMs))
          return level < floor ? [`${id} at ${sample.timeMs} ms i${level} under i${floor}`] : []
        }),
      )
    expect(dips).toEqual([])
  })
})
