import { describe, expect, it, jest } from '@jest/globals'
import { CueSimulator } from '../../sim/CueSimulator'

// Loads a cue library and runs many virtual frames, over the 5s default on a slower CI runner.
jest.setTimeout(30000)

/** When the first look has faded fully in. */
const SETTLED_MS = 400

interface RowSplit {
  front: number[]
  back: number[]
}

/**
 * The 1-based positions of the lights Cool Manual paints in its edge colour on its first look,
 * per row. The edges take green and the centre takes blue, and every light is one or the other.
 */
async function edgePositions(frontCount: number, backCount: number): Promise<RowSplit> {
  const sim = await CueSimulator.create({
    library: 'yarg-symmetry',
    frontCount,
    backCount,
    bpm: 0,
    sampleIntervalMs: 50,
  })
  try {
    sim.setCue('Cool_Manual')
    const timeline = await sim.run(SETTLED_MS)
    const sample = timeline.samples[timeline.samples.length - 1]
    const edges = (ids: string[]): number[] => {
      const positions: number[] = []
      ids.forEach((id, index) => {
        const light = sample.lights[id]
        const level = light ? (light.intensity / 255) * light.opacity : 0
        const green = light ? light.green * level : 0
        const blue = light ? light.blue * level : 0
        expect(Math.max(green, blue)).toBeGreaterThan(100)
        expect(Math.min(green, blue)).toBe(0)
        if (green > blue) positions.push(index + 1)
      })
      return positions
    }
    return { front: edges(timeline.lightOrder.front), back: edges(timeline.lightOrder.back) }
  } finally {
    sim.dispose()
  }
}

describe('Symmetry inner and outer split', () => {
  it.each([
    [5, [1, 5]],
    [6, [1, 2, 5, 6]],
    [7, [1, 2, 6, 7]],
    [10, [1, 2, 3, 8, 9, 10]],
  ])('splits a row of %i into its edge and centre lights', async (count, expected) => {
    const { front, back } = await edgePositions(count, 0)
    expect(front).toEqual(expected)
    expect(back).toEqual([])
  })

  it('splits the front and back rows of 6 the same way', async () => {
    const { front, back } = await edgePositions(6, 6)
    expect(front).toEqual([1, 2, 5, 6])
    expect(back).toEqual([1, 2, 5, 6])
  })
})
