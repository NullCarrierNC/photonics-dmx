import { describe, expect, it, jest } from '@jest/globals'
import { CueSimulator } from '../../sim/CueSimulator'
import type { SimTimeline, VenueSize } from '../../sim/types'

// Each case loads a cue library and runs 24 virtual seconds, past the 5s default on a slow runner.
jest.setTimeout(60000)

const RUN_MS = 24000
const TICK_MS = 25
const LAST_THIRD_FROM_MS = (RUN_MS * 2) / 3
const LAST_THIRD_TICKS = RUN_MS / 3 / TICK_MS

interface Rig {
  front: number
  back: number
}

/** The run of one bundled cue, with a keyframe every half second for the cues that step on them. */
async function play(
  library: string,
  cue: string,
  venue: VenueSize,
  { front, back }: Rig,
): Promise<SimTimeline> {
  const sim = await CueSimulator.create({
    library,
    frontCount: front,
    backCount: back,
    venue,
    bpm: 120,
    sampleIntervalMs: TICK_MS,
  })
  try {
    sim.setCue(cue)
    sim.loadScenario(
      Array.from({ length: RUN_MS / 500 }, (_, i) => ({
        at: 250 + i * 500,
        event: 'keyframe-next',
      })),
    )
    return await sim.run(RUN_MS)
  } finally {
    sim.dispose()
  }
}

const hex = (light: { red: number; green: number; blue: number }): string =>
  [light.red, light.green, light.blue]
    .map((v) => Math.round(v).toString(16).padStart(2, '0'))
    .join('')

/**
 * Walks the run on a fixed tick and calls `visit` with every light's colour as hex at that tick,
 * holding each light at its last sampled state between samples.
 */
function eachTick(
  timeline: SimTimeline,
  visit: (timeMs: number, colours: Map<string, string>) => void,
): void {
  const colours = new Map<string, string>()
  let next = 0
  for (let t = 0; t < RUN_MS; t += TICK_MS) {
    while (next < timeline.samples.length && timeline.samples[next].timeMs <= t) {
      for (const [id, light] of Object.entries(timeline.samples[next].lights)) {
        colours.set(id, light ? hex(light) : '000000')
      }
      next++
    }
    visit(t, colours)
  }
}

/** Ticks of the last third of the run in which some light shows one of `shades`. */
function lastThirdTicksShowing(timeline: SimTimeline, shades: string[]): number {
  let ticks = 0
  eachTick(timeline, (t, colours) => {
    if (t < LAST_THIRD_FROM_MS) return
    if ([...colours.values()].some((colour) => shades.includes(colour))) ticks++
  })
  return ticks
}

/** Ticks each light is lit over the whole run. */
function litTicks(timeline: SimTimeline): Map<string, number> {
  const lit = new Map<string, number>()
  eachTick(timeline, (_t, colours) => {
    for (const [id, colour] of colours) {
      if (colour !== '000000') lit.set(id, (lit.get(id) ?? 0) + 1)
    }
  })
  return lit
}

const RIGS: Rig[] = [
  { front: 2, back: 0 },
  { front: 3, back: 0 },
  { front: 6, back: 0 },
  { front: 3, back: 3 },
]

const YELLOW = 'ffff00'
const RED = 'ff0000'
const GREEN = '00ff00'
const BLUE = '0000ff'
const CYAN = '00ffff'
const WHITE = 'ffffff'

/**
 * Cues that run two looping chases around the 8 step ring at once, the chase checked in each and
 * the shades it shows in: on its own, or added to the other chase where both land on one light.
 * A red chase under a yellow one reads as yellow, so a red chase counts only where it shows alone.
 */
const RING_CHASES: [string, string, VenueSize, string, string[]][] = [
  ['stage-kit-alt-1', 'Harmony', 'Large', 'yellow', [YELLOW]],
  ['stage-kit-alt-1', 'Harmony', 'Small', 'green', [GREEN, CYAN]],
  ['yarg-stagekit', 'Warm_Automatic', 'Large', 'yellow', [YELLOW]],
  ['yarg-stagekit', 'Warm_Manual', 'Large', 'yellow', [YELLOW]],
  ['yarg-stagekit', 'Cool_Automatic', 'Large', 'green', [GREEN, CYAN]],
  ['yarg-stagekit', 'Cool_Manual', 'Large', 'green', [GREEN, CYAN]],
  ['yarg-stagekit', 'Score', 'Large', 'red', [RED]],
  ['yarg-stagekit', 'Score', 'Small', 'blue', [BLUE, WHITE]],
]

describe('ring chases on two lights and on rigs whose light count does not divide 8', () => {
  it.each(
    RING_CHASES.flatMap(([library, cue, venue, chase, shades]) =>
      RIGS.map((rig): [string, string, VenueSize, string, number, number, string[]] => [
        library,
        cue,
        venue,
        chase,
        rig.front,
        rig.back,
        shades,
      ]),
    ),
  )(
    '%s %s at a %s venue shows its %s chase through the last third on %i front and %i back lights',
    async (library, cue, venue, _chase, front, back, shades) => {
      const timeline = await play(library, cue, venue, { front, back })
      expect(lastThirdTicksShowing(timeline, shades)).toBeGreaterThanOrEqual(
        Math.ceil(LAST_THIRD_TICKS / 3),
      )
    },
  )
})

describe('Fade Based Searchlights', () => {
  it('lights the eleventh light as long as the tenth on a row of 12', async () => {
    const lit = litTicks(await play('yarg-fade', 'Searchlights', 'Large', { front: 12, back: 0 }))
    expect(lit.get('front-11')).toBe(lit.get('front-10'))
  })
})
