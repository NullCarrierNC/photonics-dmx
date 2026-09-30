import { afterEach, describe, expect, it } from '@jest/globals'
import { createSequencerHarness, type SequencerHarness } from '../helpers/sequencerHarness'
import type { Effect, EffectTransition, RGBIO, TrackedLight } from '../../types'

const RED: RGBIO = { red: 255, green: 0, blue: 0, intensity: 255, opacity: 1, blendMode: 'replace' }
const GREEN: RGBIO = { ...RED, red: 0, green: 255 }

type Step = Partial<EffectTransition> & { duration?: number }

const chase = (lights: TrackedLight[], count: number, step: Step): Effect => ({
  id: 'chase',
  description: 'chase',
  transitions: Array.from({ length: count }, (_, index) => {
    const { duration = 0, ...timing } = step
    return {
      lights,
      layer: 2,
      waitForCondition: 'none',
      waitForTime: 0,
      waitUntilCondition: 'none',
      waitUntilTime: 0,
      ...timing,
      transform: { color: index % 2 === 0 ? RED : GREEN, easing: 'linear', duration },
    }
  }),
})

let harness: SequencerHarness | undefined

afterEach(() => {
  harness?.cleanup()
  harness = undefined
})

/**
 * Runs the chase from its submission, ticking by each gap in `ticks` in turn, and returns the
 * elapsed time at which its completion callback fired, with every elapsed time a colour changed.
 */
const runChase = (
  count: number,
  step: Step,
  ticks: number[],
): { doneAt: number; changes: number[] } => {
  harness = createSequencerHarness({ frontCount: 1, backCount: 0 })
  const lights = harness.lightManager.getLights(['front'], 'all')
  let elapsed = 0
  let doneAt = -1
  harness.sequencer.addEffectUnblockedNameWithCallback('chase', chase(lights, count, step), () => {
    if (doneAt < 0) doneAt = elapsed
  })
  const changes: number[] = []
  let last: string | undefined
  for (let tick = 0; doneAt < 0 && elapsed < 20000; tick++) {
    elapsed += ticks[tick % ticks.length]
    harness.advanceBy(ticks[tick % ticks.length])
    const state = harness.getLightState(lights[0].id)
    const shown = `${state?.red}/${state?.green}`
    if (shown !== last) changes.push(elapsed)
    last = shown
  }
  return { doneAt, changes }
}

describe('a chase of timed steps against the wall clock', () => {
  it.each([10, 50])(
    'ten 100 ms holds finish within one frame of 1000 ms at a %i ms clock',
    (tick) => {
      const { doneAt } = runChase(10, { waitUntilCondition: 'delay', waitUntilTime: 100 }, [tick])
      expect(doneAt).toBeGreaterThanOrEqual(1000)
      expect(doneAt).toBeLessThanOrEqual(1000 + tick)
    },
  )

  it.each([10, 50])(
    'ten 100 ms fades finish within one frame of 1000 ms at a %i ms clock',
    (tick) => {
      const { doneAt } = runChase(10, { duration: 100 }, [tick])
      expect(doneAt).toBeGreaterThanOrEqual(1000)
      expect(doneAt).toBeLessThanOrEqual(1000 + tick)
    },
  )

  it('ten 50 ms fades each held 50 ms finish within one frame of 1000 ms', () => {
    const { doneAt } = runChase(
      10,
      { duration: 50, waitUntilCondition: 'delay', waitUntilTime: 50 },
      [10],
    )
    expect(doneAt).toBeLessThanOrEqual(1010)
  })

  it('starts each of ten 100 ms holds within one frame of its time at a 30 ms clock', () => {
    const { changes } = runChase(10, { waitUntilCondition: 'delay', waitUntilTime: 100 }, [30])
    expect(changes).toHaveLength(10)
    changes.slice(1).forEach((at, index) => {
      expect(at - (index + 1) * 100).toBeGreaterThanOrEqual(0)
      expect(at - (index + 1) * 100).toBeLessThan(30)
    })
  })

  it('starts each of ten steps that wait 100 ms before they start on its time', () => {
    const { changes } = runChase(10, { waitForCondition: 'delay', waitForTime: 100 }, [10])
    expect(changes.slice(1)).toEqual([100, 200, 300, 400, 500, 600, 700, 800, 900, 1000])
  })

  it('keeps each step on its authored length when the frames arrive unevenly', () => {
    const { doneAt, changes } = runChase(
      10,
      { waitUntilCondition: 'delay', waitUntilTime: 100 },
      [7, 13, 9, 11, 12, 8],
    )
    expect(doneAt).toBeLessThanOrEqual(1013)
    changes.slice(1).forEach((at, index) => {
      expect(Math.abs(at - (index + 1) * 100)).toBeLessThanOrEqual(13)
    })
  })

  it('shows every step of a chase faster than the clock for one frame', () => {
    const { changes } = runChase(6, { waitUntilCondition: 'delay', waitUntilTime: 30 }, [50])
    expect(changes).toEqual([50, 100, 150, 200, 250, 300])
  })

  it('shortens at most the one step a stall overruns', () => {
    const ticks = [...Array<number>(20).fill(10), 350, ...Array<number>(200).fill(10)]
    const { changes } = runChase(10, { waitUntilCondition: 'delay', waitUntilTime: 100 }, ticks)
    const gaps = changes.slice(1).map((at, index) => at - changes[index])
    expect(gaps.filter((gap) => gap < 90).length).toBeLessThanOrEqual(1)
  })
})
