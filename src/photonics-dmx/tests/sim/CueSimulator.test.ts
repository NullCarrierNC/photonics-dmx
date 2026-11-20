import { afterAll, beforeAll, describe, it, expect, jest } from '@jest/globals'
import { CueSimulator } from '../../sim/CueSimulator'
import type { SimLightSample, SimSample, SimTimeline } from '../../sim/types'
import { starPowerPlayers, type StarPowerPlayers } from '../../sim/starPowerFrame'
import { STAR_POWER_PLAYERS, type StarPowerPlayer } from '../../cues/types/cueTypes'
import { alt1DataDir } from '../helpers/retiredLibraries'

// Loads a cue library and runs many virtual frames, and the first test also absorbs the library
// load, which is over the 5s default on a slower CI runner.
jest.setTimeout(30000)

/**
 * Self-verification for the cue simulation harness. These exercise the real loader, registry,
 * CueHandler, Sequencer and LightStateManager against the bundled Stage Kit v2 library, so
 * they double as the first automated cue-behaviour regression tests.
 */

const LIBRARY = 'yarg-stagekit'

function sampleNearest(timeline: SimTimeline, timeMs: number): SimSample {
  let best = timeline.samples[0]
  for (const sample of timeline.samples) {
    if (Math.abs(sample.timeMs - timeMs) < Math.abs(best.timeMs - timeMs)) {
      best = sample
    }
  }
  return best
}

describe('CueSimulator', () => {
  // Static washes (Intro, Silhouettes) author a single `replace` on the base layer, which the
  // sequencer holds for the life of the cue. This pins that persistence: a v2 Silhouettes green
  // wash must still be fully lit at the end of the run.
  it('captures a stable green wash for a persistent base-layer cue', async () => {
    const sim = await CueSimulator.create({
      library: LIBRARY,
      frontCount: 4,
      backCount: 4,
      bpm: 0,
    })
    try {
      sim.setCue('Silhouettes')
      const timeline = await sim.run(1000)

      const allIds = [...timeline.lightOrder.front, ...timeline.lightOrder.back]
      for (const id of allIds) {
        const state = sim.getLightState(id)
        expect(state).not.toBeNull()
        expect(state!.green).toBeGreaterThan(0)
        expect(state!.red).toBe(0)
        expect(state!.blue).toBe(0)
      }

      // The wash is stable: the final sampled frame matches the live state for every light.
      const finalSample = timeline.samples[timeline.samples.length - 1]
      for (const id of allIds) {
        expect(finalSample.lights[id]?.green).toBeGreaterThan(0)
      }
    } finally {
      sim.dispose()
    }
  })

  it('chases a single blue light around the ring for Menu', async () => {
    const sim = await CueSimulator.create({
      library: LIBRARY,
      frontCount: 4,
      backCount: 4,
      bpm: 0,
      sampleIntervalMs: 25,
    })
    try {
      sim.setCue('Menu')
      const timeline = await sim.run(2200)

      const ringIds = [...timeline.lightOrder.front, ...timeline.lightOrder.back]
      // Menu sits a low-blue wash on every light (the "off" state), with one bright blue light
      // stepping around the ring on top. Compare effective brightness (blue scaled by intensity and
      // opacity) so the bright chase light is distinguished from the dim floor.
      const litAt = (timeMs: number): string | null => {
        const sample = sampleNearest(timeline, timeMs)
        let bestId: string | null = null
        let bestBlue = 100 // require a clearly-lit blue, brighter than the low-blue floor
        for (const id of ringIds) {
          const light = sample.lights[id]
          const blue = light ? light.blue * (light.intensity / 255) * light.opacity : 0
          if (blue > bestBlue) {
            bestBlue = blue
            bestId = id
          }
        }
        return bestId
      }

      // Something is lit early, and the lit position advances over time (the chase moves).
      const early = litAt(350)
      const later = litAt(1350)
      expect(early).not.toBeNull()
      expect(later).not.toBeNull()
      expect(early).not.toBe(later)

      // The chase should visit several distinct lights across the run.
      const visited = new Set<string>()
      for (let t = 300; t <= 2100; t += 250) {
        const id = litAt(t)
        if (id) {
          visited.add(id)
        }
      }
      expect(visited.size).toBeGreaterThanOrEqual(3)
    } finally {
      sim.dispose()
    }
  })

  it('toggles the Default wash colour on keyframe-next', async () => {
    const sim = await CueSimulator.create({
      library: LIBRARY,
      frontCount: 4,
      backCount: 4,
      venue: 'Large',
      bpm: 0,
    })
    try {
      sim.setCue('Default')
      sim.schedule({ at: 600, event: 'keyframe-next' })
      const timeline = await sim.run(1200)

      const frontId = timeline.lightOrder.front[0]
      const dominant = (timeMs: number): 'red' | 'blue' | 'none' => {
        const light = sampleNearest(timeline, timeMs).lights[frontId]
        if (!light) {
          return 'none'
        }
        if (light.blue > light.red && light.blue > 50) {
          return 'blue'
        }
        if (light.red > light.blue && light.red > 50) {
          return 'red'
        }
        return 'none'
      }

      const before = dominant(450)
      const after = dominant(1050)
      expect(before).not.toBe('none')
      expect(after).not.toBe('none')
      expect(before).not.toBe(after)
    } finally {
      sim.dispose()
    }
  })

  it('toggles the blue odd-light overlay on each vocal note-off in Silhouettes_Spotlight', async () => {
    const sim = await CueSimulator.create({
      library: LIBRARY,
      frontCount: 4,
      backCount: 4,
      venue: 'Large',
      bpm: 0,
    })
    try {
      // Coming from Dischord, the spotlight holds a green wash with blue on the odd lights;
      // each vocal note-off toggles that blue overlay (so an odd light reads cyan, then green).
      sim.setCue('Dischord')
      sim.loadScenario([
        { at: 200, cue: 'Silhouettes_Spotlight' },
        { at: 400, event: 'vocal-note' },
        { at: 600, event: 'vocal-note-off' },
        { at: 900, event: 'vocal-note' },
        { at: 1100, event: 'vocal-note-off' },
      ])
      const timeline = await sim.run(1400)

      // front-2 is an odd (blue) light; front-1 is an even light that stays green throughout.
      const oddId = timeline.lightOrder.front[1]
      const evenId = timeline.lightOrder.front[0]

      const isBlueOn = (timeMs: number): boolean => {
        const light = sampleNearest(timeline, timeMs).lights[oddId]
        return (light?.blue ?? 0) > 100
      }

      // Blue starts on (cyan), drops after the first note-off, returns after the second.
      expect(isBlueOn(300)).toBe(true)
      expect(isBlueOn(700)).toBe(false)
      expect(isBlueOn(1200)).toBe(true)

      // The green wash is always present, and the even light never picks up blue.
      for (const t of [300, 700, 1200]) {
        const odd = sampleNearest(timeline, t).lights[oddId]
        const even = sampleNearest(timeline, t).lights[evenId]
        expect(odd?.green ?? 0).toBeGreaterThan(0)
        expect(even?.green ?? 0).toBeGreaterThan(0)
        expect(even?.blue ?? 0).toBeLessThan(50)
      }
    } finally {
      sim.dispose()
    }
  })

  it('opens Warm_Automatic on its first step, held for the beat it starts on', async () => {
    const sim = await CueSimulator.create({
      library: LIBRARY,
      frontCount: 4,
      backCount: 4,
      bpm: 120,
      sampleIntervalMs: 10,
    })
    try {
      sim.setCue('Warm_Automatic')
      const timeline = await sim.run(700)

      const firstFront = timeline.lightOrder.front[0]
      // The timeline keeps a row only when something changes, so the last row at or before a
      // time is what the rig showed then.
      const lit = (timeMs: number): boolean => {
        const shown = timeline.samples.filter((s) => s.timeMs <= timeMs).at(-1)
        const light = shown?.lights[firstFront]
        return light !== null && light !== undefined && light.intensity > 0
      }
      expect([lit(10), lit(250), lit(490), lit(650)]).toEqual([true, true, true, false])
    } finally {
      sim.dispose()
    }
  })

  it('refuses a spectrum step, which only audio frames carry', async () => {
    const sim = await CueSimulator.create({ library: LIBRARY, bpm: 0 })
    try {
      sim.setCue('Intro')
      sim.schedule({ at: 100, spectrum: 'bass' })
      await expect(sim.run(300)).rejects.toThrow(/audio frames only/)
    } finally {
      sim.dispose()
    }
  })

  describe('Stomp', () => {
    /** Runs Stomp with keyframes at `keyframesAt` and reads whether the rig is lit at each time. */
    async function stompLit(keyframesAt: number[], timesMs: number[]): Promise<boolean[]> {
      const sim = await CueSimulator.create({
        library: LIBRARY,
        frontCount: 4,
        backCount: 4,
        venue: 'Large',
        bpm: 0,
      })
      try {
        sim.setCue('Stomp')
        sim.loadScenario(keyframesAt.map((at) => ({ at, event: 'keyframe-next' })))
        const timeline = await sim.run(Math.max(...timesMs) + 100)
        return timesMs.map((t) =>
          Object.values(sampleNearest(timeline, t).lights).some(
            (light) =>
              light !== null &&
              light.opacity > 0 &&
              light.intensity > 0 &&
              light.red + light.green + light.blue > 0,
          ),
        )
      } finally {
        sim.dispose()
      }
    }

    it('lights until the first keyframe, then turns off and on with each one', async () => {
      expect(await stompLit([400, 800], [200, 600, 1000])).toEqual([true, false, true])
    })

    it('turns off on a keyframe that arrives in its first frame', async () => {
      expect(await stompLit([0, 400], [200, 600])).toEqual([false, true])
    })

    /** Runs Stomp with keyframes at 400, 800 and 1200 ms and reads every light at `timesMs`. */
    async function stompRows(
      frontCount: number,
      backCount: number,
      timesMs: number[],
    ): Promise<(SimLightSample | null)[][]> {
      const sim = await CueSimulator.create({
        library: LIBRARY,
        frontCount,
        backCount,
        venue: 'Large',
        bpm: 0,
      })
      try {
        sim.setCue('Stomp')
        sim.loadScenario([400, 800, 1200].map((at) => ({ at, event: 'keyframe-next' })))
        const timeline = await sim.run(Math.max(...timesMs) + 100)
        const ids = [...timeline.lightOrder.front, ...timeline.lightOrder.back]
        return timesMs.map((t) => {
          const sample = sampleNearest(timeline, t)
          return ids.map((id) => sample.lights[id] ?? null)
        })
      } finally {
        sim.dispose()
      }
    }

    const shown = (light: SimLightSample | null): number =>
      light
        ? Math.max(light.red, light.green, light.blue) * (light.intensity / 255) * light.opacity
        : 0

    it.each([
      [3, 0],
      [5, 0],
      [3, 3],
      [6, 0],
      [7, 0],
    ])(
      'lights every light in a lit step and none in a dark step on %i front and %i back lights',
      async (frontCount, backCount) => {
        const [lit, dark, litAgain, darkAgain] = await stompRows(
          frontCount,
          backCount,
          [200, 600, 1000, 1400],
        )

        for (const step of [lit, litAgain]) {
          expect(step.map((light) => shown(light) > 0)).toEqual(step.map(() => true))
        }
        for (const step of [dark, darkAgain]) {
          expect(step.map(shown)).toEqual(step.map(() => 0))
        }
      },
    )

    it('lights a row of four yellow, green, green, red', async () => {
      const [lit] = await stompRows(4, 0, [200])
      const colour = (light: SimLightSample | null): string => {
        if (!light || shown(light) === 0) return 'black'
        if (light.red > 0 && light.green > 0) return 'yellow'
        return light.red > 0 ? 'red' : 'green'
      }

      expect(lit.map(colour)).toEqual(['yellow', 'green', 'green', 'red'])
    })
  })

  describe('against yarg-alt1', () => {
    let alt1: ReturnType<typeof alt1DataDir>
    beforeAll(() => {
      alt1 = alt1DataDir()
    })
    afterAll(() => alt1.dispose())

    it('refuses a cue that only the default library carries', async () => {
      const sim = await CueSimulator.create({ library: 'yarg-alt1', baseDir: alt1.baseDir, bpm: 0 })
      try {
        expect(() => sim.setCue('Warm_Automatic')).toThrow(
          /Unknown cue 'Warm_Automatic' in 'yarg-alt1'/,
        )
      } finally {
        sim.dispose()
      }
    })

    it('refuses a scenario cue change to a cue that only the default library carries', async () => {
      const sim = await CueSimulator.create({ library: 'yarg-alt1', baseDir: alt1.baseDir, bpm: 0 })
      try {
        sim.setCue('Cool_Automatic')
        sim.schedule({ at: 100, cue: 'Warm_Automatic' })
        await expect(sim.run(300)).rejects.toThrow(/Unknown cue 'Warm_Automatic' in 'yarg-alt1'/)
      } finally {
        sim.dispose()
      }
    })
  })

  it('runs a cue the handler acts on itself in a library that carries no such cue', async () => {
    const sim = await CueSimulator.create({ library: 'yarg-fade', bpm: 0 })
    try {
      sim.setCue('Blackout_Fast')
      const timeline = await sim.run(300)
      expect(timeline.cue).toBe('Blackout_Fast')
    } finally {
      sim.dispose()
    }
  })

  describe('star power', () => {
    const run = async (cue: string, durationMs: number) => {
      const sim = await CueSimulator.create({
        library: LIBRARY,
        frontCount: 4,
        backCount: 4,
        bpm: 0,
        sampleIntervalMs: 50,
      })
      try {
        sim.setCue(cue)
        sim.loadScenario([
          { at: 500, starPower: [true, false, false, false] },
          { at: 2500, starPower: [false, false, false, false] },
        ])
        return await sim.run(durationMs)
      } finally {
        sim.dispose()
      }
    }
    const redAt = (timeline: SimTimeline, timeMs: number, id: string): number =>
      sampleNearest(timeline, timeMs).lights[id]?.red ?? 0

    // Intro is a green wash, so red shows the white star power overlay alone.
    it("lights player 1's front and mirrored back light white over the look, then fades them", async () => {
      const timeline = await run('Intro', 3500)

      expect(redAt(timeline, 400, 'front-1')).toBe(0)
      expect(redAt(timeline, 1000, 'front-1')).toBeGreaterThan(200)
      expect(redAt(timeline, 1000, 'back-8')).toBeGreaterThan(200)
      expect(redAt(timeline, 1000, 'front-2')).toBe(0)
      expect(redAt(timeline, 1000, 'back-7')).toBe(0)
      expect(redAt(timeline, 3400, 'front-1')).toBe(0)
      expect(redAt(timeline, 3400, 'back-8')).toBe(0)
    })

    it('runs the star power cue under test with the players in its frames', async () => {
      const timeline = await run('StarPower', 1500)

      expect(redAt(timeline, 1000, 'front-1')).toBeGreaterThan(200)
      expect(redAt(timeline, 1000, 'front-2')).toBe(0)
    })

    /**
     * The lights shining white a moment into each player's own star power, on the cue alone, in a
     * song with `players` players, whose count the frames carry from the start as YARG's do.
     */
    const whitePerPlayer = async (
      frontCount: number,
      backCount: number,
      players: StarPowerPlayer = 4,
    ): Promise<string[][]> => {
      const lit: string[][] = []
      for (const player of STAR_POWER_PLAYERS.slice(0, players)) {
        const starPower = starPowerPlayers(players, (p) => p === player)
        const noneActive = starPowerPlayers(players, () => false)
        const sim = await CueSimulator.create({
          library: LIBRARY,
          frontCount,
          backCount,
          bpm: 0,
          sampleIntervalMs: 50,
        })
        try {
          sim.setCue('StarPower')
          sim.loadScenario([
            { at: 0, starPower: noneActive },
            { at: 500, starPower },
          ])
          const timeline = await sim.run(1000)
          const { lights } = sampleNearest(timeline, 1000)
          const ids = [...timeline.lightOrder.front, ...timeline.lightOrder.back]
          lit.push(
            ids.filter((id) => {
              const light = lights[id]
              return !!light && light.red > 200 && light.green > 200 && light.blue > 200
            }),
          )
        } finally {
          sim.dispose()
        }
      }
      return lit
    }

    it.each([
      ['a three-light front row', 3, 3, [['front-1'], ['front-2'], ['front-3'], ['front-2']]],
      [
        'a one-light front row, mirrored on eight back lights',
        1,
        8,
        [
          ['front-1', 'back-8', 'back-9'],
          ['front-1', 'back-6', 'back-7'],
          ['front-1', 'back-4', 'back-5'],
          ['front-1', 'back-2', 'back-3'],
        ],
      ],
      [
        'a two-light front row, mirrored on four back lights',
        2,
        4,
        [
          ['front-1', 'back-6'],
          ['front-2', 'back-5'],
          ['front-1', 'back-4'],
          ['front-2', 'back-3'],
        ],
      ],
      [
        'four front lights, with no mirror on three back lights',
        4,
        3,
        [['front-1'], ['front-2'], ['front-3'], ['front-4']],
      ],
    ])("lights each player's share of %s", async (_, frontCount, backCount, expected) => {
      expect(await whitePerPlayer(frontCount, backCount)).toEqual(expected)
    })

    it.each<[string, StarPowerPlayer, number, number, string[][]]>([
      [
        'one player takes the whole rig',
        1,
        4,
        4,
        [['front-1', 'front-2', 'front-3', 'front-4', 'back-5', 'back-6', 'back-7', 'back-8']],
      ],
      [
        'two players take a half each, mirrored',
        2,
        4,
        4,
        [
          ['front-1', 'front-2', 'back-7', 'back-8'],
          ['front-3', 'front-4', 'back-5', 'back-6'],
        ],
      ],
      [
        'two players leave the middle of an odd row to the look',
        2,
        5,
        2,
        [
          ['front-1', 'front-2', 'back-7'],
          ['front-4', 'front-5', 'back-6'],
        ],
      ],
      [
        'three players take a third each, mirrored',
        3,
        6,
        6,
        [
          ['front-1', 'front-2', 'back-11', 'back-12'],
          ['front-3', 'front-4', 'back-9', 'back-10'],
          ['front-5', 'front-6', 'back-7', 'back-8'],
        ],
      ],
      [
        'three players skip the mirror on two back lights',
        3,
        3,
        2,
        [['front-1'], ['front-2'], ['front-3']],
      ],
      [
        'two players share a one-light front row, mirrored on two back lights',
        2,
        1,
        2,
        [
          ['front-1', 'back-3'],
          ['front-1', 'back-2'],
        ],
      ],
    ])(
      'splits the rig by player count: %s',
      async (_, players, frontCount, backCount, expected) => {
        expect(await whitePerPlayer(frontCount, backCount, players)).toEqual(expected)
      },
    )

    it('refuses a starPower step that does not give one to four booleans', async () => {
      const sim = await CueSimulator.create({ library: LIBRARY, bpm: 0 })
      try {
        sim.setCue('Intro')
        sim.schedule({
          at: 100,
          starPower: [true, false, false, false, false] as unknown as StarPowerPlayers,
        })
        await expect(sim.run(300)).rejects.toThrow(/one to four booleans/)
      } finally {
        sim.dispose()
      }
    })
  })
})
