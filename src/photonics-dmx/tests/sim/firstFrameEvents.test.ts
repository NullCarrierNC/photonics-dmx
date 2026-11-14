import { describe, expect, it, jest } from '@jest/globals'
import { CueSimulator } from '../../sim/CueSimulator'
import type { SimTimeline } from '../../sim/types'

// Loads a cue library and runs many virtual frames, over the 5s default on a slower CI runner.
jest.setTimeout(30000)

const STEP_MS = 20
const WINDOW_MS = 380

/** Each front and back light's colour at its shown level, on a fixed time grid. */
function colours(timeline: SimTimeline): number[][][] {
  const ids = [...timeline.lightOrder.front, ...timeline.lightOrder.back]
  const shown = ids.map(() => [0, 0, 0])
  const grid: number[][][] = []
  let next = 0
  for (let ms = 0; ms <= WINDOW_MS; ms += STEP_MS) {
    while (next < timeline.samples.length && timeline.samples[next].timeMs <= ms) {
      const sample = timeline.samples[next++]
      ids.forEach((id, index) => {
        const light = sample.lights[id]
        if (light === undefined) return
        const level = light ? (light.intensity / 255) * light.opacity : 0
        shown[index] = light
          ? [light.red * level, light.green * level, light.blue * level]
          : [0, 0, 0]
      })
    }
    grid.push(shown.map((colour) => [...colour]))
  }
  return grid
}

/** Plays the cue alone, or with `event` on the frame that starts it. */
async function play(library: string, cue: string, event?: string): Promise<number[][][]> {
  const sim = await CueSimulator.create({
    library,
    frontCount: 4,
    backCount: 4,
    venue: 'Large',
    bpm: 0,
    sampleIntervalMs: STEP_MS,
  })
  try {
    sim.setCue(cue)
    if (event) sim.loadScenario([{ at: 0, event }])
    return colours(await sim.run(WINDOW_MS))
  } finally {
    sim.dispose()
  }
}

/** The largest difference in any light's colour channel between two runs. */
function largestDifference(a: number[][][], b: number[][][]): number {
  let largest = 0
  a.forEach((row, time) =>
    row.forEach((colour, light) =>
      colour.forEach((value, channel) => {
        largest = Math.max(largest, Math.abs(value - b[time][light][channel]))
      }),
    ),
  )
  return largest
}

describe('an event on the frame that starts a cue', () => {
  it.each([
    ['yarg-fade', 'Searchlights', 'measure'],
    ['yarg-stagekit', 'Default', 'drum-red'],
    ['yarg-sweeps', 'Dischord', 'drum-red'],
    ['yarg-symmetry', 'Verse', 'vocal-note'],
    ['yarg-wash', 'Stomp', 'drum-red'],
  ])('shows on the lights of %s %s for a %s', async (library, cue, event) => {
    const alone = await play(library, cue)
    const withEvent = await play(library, cue, event)

    expect(largestDifference(alone, withEvent)).toBeGreaterThan(50)
  })
})
