import * as fs from 'fs'
import * as path from 'path'
import { describe, expect, it, jest } from '@jest/globals'
import { CueSimulator } from '../../sim/CueSimulator'
import type {
  ScenarioEntry,
  SimLightSample,
  SimSample,
  SimTimeline,
  VenueSize,
} from '../../sim/types'

jest.setTimeout(60000)

const LIBRARY = 'yarg-interference'
const LIBRARY_FILE = path.resolve(
  __dirname,
  '../../../../resources/defaults/node-data/cues/yarg/yarg-interference.json',
)

const CUE_TYPES = [
  'Fallback',
  'Intro',
  'Silhouettes',
  'Flare_Fast',
  'Flare_Slow',
  'Menu',
  'Score',
  'Warm_Automatic',
  'Warm_Manual',
  'Cool_Automatic',
  'Cool_Manual',
  'Harmony',
  'Searchlights',
  'Sweep',
  'BigRockEnding',
  'Default',
  'Stomp',
  'Dischord',
  'Frenzy',
  'Silhouettes_Spotlight',
  'Verse',
  'Chorus',
]

/** Cues the game drives from its beat grid and keyframes. */
const GRID_CUES = [
  'Warm_Automatic',
  'Warm_Manual',
  'Cool_Automatic',
  'Cool_Manual',
  'Harmony',
  'Searchlights',
  'Sweep',
  'BigRockEnding',
  'Default',
  'Stomp',
  'Dischord',
  'Frenzy',
  'Verse',
  'Chorus',
]

/** Cues whose first step after cue start lands on the first beat. */
const BEAT_CUES = [
  'Warm_Automatic',
  'Cool_Automatic',
  'Harmony',
  'Searchlights',
  'Sweep',
  'BigRockEnding',
  'Stomp',
  'Dischord',
  'Frenzy',
  'Verse',
  'Chorus',
  'Flare_Slow',
  'Flare_Fast',
]

/** Cues that may step every half beat. */
const FAST_CUES = new Set(['BigRockEnding', 'Frenzy'])

const every = (event: string, fromMs: number, stepMs: number, untilMs: number): ScenarioEntry[] =>
  Array.from({ length: Math.floor((untilMs - fromMs) / stepMs) + 1 }, (_, i) => ({
    at: fromMs + i * stepMs,
    event,
  }))

const keyframes = every('keyframe-next', 750, 500, 5750)

/** What drives each cue type that the beat alone does not. */
const SCENARIOS: Record<string, ScenarioEntry[]> = {
  Default: keyframes,
  Stomp: keyframes,
  Warm_Manual: keyframes,
  Cool_Manual: keyframes,
  Dischord: keyframes,
}

/** Kicks on 1 and 3, snares on 2 and 4, two crashes, and a singer at 120 BPM. */
const band: ScenarioEntry[] = [
  ...Array.from({ length: 12 }, (_, i) => ({
    at: 505 + i * 500,
    event: i % 2 === 0 ? 'drum-red' : 'drum-kick',
  })),
  { at: 2005, event: 'drum-green-cymbal' },
  { at: 4005, event: 'drum-blue-cymbal' },
  ...every('vocal-note', 1000, 500, 1500),
  ...every('vocal-note-off', 1250, 500, 1750),
  { at: 2000, event: 'vocal-note' },
  { at: 3500, event: 'vocal-note-off' },
]

interface RunOptions {
  front?: number
  back?: number
  venue?: VenueSize
  scenario?: ScenarioEntry[]
}

async function run(
  cue: string,
  durationMs: number,
  options: RunOptions = {},
): Promise<SimTimeline> {
  const sim = await CueSimulator.create({
    library: LIBRARY,
    frontCount: options.front ?? 4,
    backCount: options.back ?? 4,
    bpm: 120,
    venue: options.venue ?? 'Large',
    sampleIntervalMs: 25,
  })
  try {
    sim.setCue(cue)
    if (options.scenario) sim.loadScenario(options.scenario)
    return await sim.run(durationMs)
  } finally {
    sim.dispose()
  }
}

const lightIds = (timeline: SimTimeline): string[] => [
  ...timeline.lightOrder.front,
  ...timeline.lightOrder.back,
]

const isLit = (light: SimLightSample | null | undefined): light is SimLightSample =>
  !!light && light.intensity > 0 && light.opacity > 0 && light.red + light.green + light.blue > 0

const litIds = (timeline: SimTimeline, sample: SimSample): string[] =>
  lightIds(timeline).filter((id) => isLit(sample.lights[id]))

const rgbOf = (light: SimLightSample): string => `${light.red},${light.green},${light.blue}`

/** What a light shows, colour and level, or `off`. */
const look = (light: SimLightSample | null | undefined): string =>
  isLit(light) ? `${rgbOf(light)}@${light.intensity}` : 'off'

/** The colour family a light reads as, from which channels are on. */
const colourClass = (light: SimLightSample | null | undefined): string =>
  isLit(light)
    ? [light.red, light.green, light.blue].map((channel) => (channel > 40 ? '1' : '0')).join('')
    : 'off'

/** The sample in force at `timeMs`: the timeline keeps only rows that change. */
const stateAt = (timeline: SimTimeline, timeMs: number): SimSample | undefined => {
  let found: SimSample | undefined
  for (const sample of timeline.samples) {
    if (sample.timeMs > timeMs) break
    found = sample
  }
  return found
}

/** Sample times in [fromMs, toMs), with the state in force at fromMs first. */
const timesIn = (timelines: SimTimeline[], fromMs: number, toMs: number): number[] =>
  [
    ...new Set([
      fromMs,
      ...timelines.flatMap((t) =>
        t.samples.map((s) => s.timeMs).filter((ms) => ms > fromMs && ms < toMs),
      ),
    ]),
  ].sort((a, b) => a - b)

/** The lights whose look differs between two runs of a cue at any time in [fromMs, toMs). */
const differences =
  (base: SimTimeline, other: SimTimeline) =>
  (fromMs: number, toMs: number): string[] =>
    timesIn([base, other], fromMs, toMs).flatMap((ms) => {
      const a = stateAt(base, ms)
      const b = stateAt(other, ms)
      return lightIds(other).filter((id) => look(a?.lights[id]) !== look(b?.lights[id]))
    })

/** A dissolve shows its in-between colours for less than this. */
const DISSOLVE_MS = 150
/** Half a beat at 120 BPM, less the dissolves either side of a hold. */
const HALF_BEAT_MS = 250 - 2 * 60

/**
 * The colours a light settles on and how long each holds, as [start ms, length ms]: colours
 * shown for less than a dissolve between two others are passed through, not held.
 */
const settledHolds = (timeline: SimTimeline, id: string, untilMs: number): [number, number][] => {
  const runs: { cls: string; startMs: number; endMs: number }[] = []
  for (let ms = 0; ms < untilMs; ms += 25) {
    const cls = colourClass(stateAt(timeline, ms)?.lights[id])
    const last = runs[runs.length - 1]
    if (last && last.cls === cls) last.endMs = ms + 25
    else runs.push({ cls, startMs: ms, endMs: ms + 25 })
  }
  const settled = runs.filter(
    (r, i) => i === 0 || i === runs.length - 1 || r.endMs - r.startMs >= DISSOLVE_MS,
  )
  const merged: { cls: string; startMs: number; endMs: number }[] = []
  for (const r of settled) {
    const last = merged[merged.length - 1]
    if (last && last.cls === r.cls) last.endMs = r.endMs
    else merged.push({ ...r })
  }
  return merged.map((r, i) => {
    const next = merged[i + 1]
    return [r.startMs, (next ? next.startMs : r.endMs) - r.startMs]
  })
}

/** The lights whose `channel` is on at `timeMs`, joined for comparison. */
const carrying = (
  timeline: SimTimeline,
  timeMs: number,
  channel: 'red' | 'green' | 'blue',
): string =>
  lightIds(timeline)
    .filter((id) => {
      const light = stateAt(timeline, timeMs)?.lights[id]
      return isLit(light) && light[channel] > 40
    })
    .join(',')

describe('yarg-interference library', () => {
  const library: { cues: { cueType: string }[] } = JSON.parse(fs.readFileSync(LIBRARY_FILE, 'utf8'))

  it('serves every Stage Kit look cue type plus Verse and Chorus, leaving star power out', () => {
    expect(library.cues.map((cue) => cue.cueType).sort()).toEqual([...CUE_TYPES].sort())
  })

  it.each(CUE_TYPES)('%s lights the 4+4 rig within 2 s', async (cue) => {
    const timeline = await run(cue, 2000, { scenario: SCENARIOS[cue] })
    expect(timeline.samples.some((sample) => litIds(timeline, sample).length > 0)).toBe(true)
  })

  describe.each([
    [4, 0],
    [4, 4],
  ])('on %i+%i at 120 BPM', (front, back) => {
    it.each(GRID_CUES)('%s changes at least once every 600 ms', async (cue) => {
      const timeline = await run(cue, 6000, { front, back, scenario: SCENARIOS[cue] })
      const ids = lightIds(timeline)
      const frame = (sample: SimSample): string =>
        ids.map((id) => look(sample.lights[id])).join('|')
      const still: number[] = []
      for (let fromMs = 600; fromMs + 600 <= 6000; fromMs += 600) {
        const frames = timesIn([timeline], fromMs, fromMs + 600).map((ms) =>
          frame(stateAt(timeline, ms)!),
        )
        if (new Set(frames).size < 2) still.push(fromMs)
      }
      expect(still).toEqual([])
    })

    it.each(CUE_TYPES)(
      '%s changes no light colour more often than the beat allows',
      async (cue) => {
        const timeline = await run(cue, 6000, { front, back })
        const limit = FAST_CUES.has(cue) ? 4 : 2
        const busy: string[] = []
        for (const id of lightIds(timeline)) {
          for (let fromMs = 500; fromMs + 500 <= 6000; fromMs += 500) {
            const classes = timesIn([timeline], fromMs, fromMs + 500).map((ms) =>
              colourClass(stateAt(timeline, ms)?.lights[id]),
            )
            const changes = classes.slice(1).filter((c, i) => c !== classes[i]).length
            if (changes > limit) busy.push(`${id} ${changes} from ${fromMs} ms`)
          }
        }
        expect(busy).toEqual([])
      },
    )

    it.each(CUE_TYPES)(
      '%s holds every colour for at least half a beat with the band playing',
      async (cue) => {
        const timeline = await run(cue, 6000, { front, back, scenario: band })
        const brief: string[] = []
        for (const id of lightIds(timeline)) {
          const holds = settledHolds(timeline, id, 6000)
          holds.slice(1, -1).forEach(([startMs, lengthMs]) => {
            if (lengthMs < HALF_BEAT_MS) brief.push(`${id} ${lengthMs} ms from ${startMs} ms`)
          })
        }
        expect(brief).toEqual([])
      },
    )

    it.each(BEAT_CUES)('%s steps on the first beat after the cue starts', async (cue) => {
      const timeline = await run(cue, 1000, { front, back })
      const frame = (ms: number): string =>
        lightIds(timeline)
          .map((id) => look(stateAt(timeline, ms)?.lights[id]))
          .join('|')
      expect(frame(675)).not.toEqual(frame(475))
    })
  })

  it.each([
    ['Verse', 'green'],
    ['Chorus', 'green'],
    ['Cool_Manual', 'green'],
  ] as const)(
    '%s moves its second split on the measure and holds it through the other beats',
    async (cue, channel) => {
      const timeline = await run(cue, 4500, { front: 4, back: 0 })
      const at = (ms: number): string => carrying(timeline, ms, channel)
      expect(at(2300)).not.toEqual(at(1900))
      expect(at(4300)).not.toEqual(at(3900))
      for (const beatMs of [1000, 1500, 2500, 3000, 3500]) {
        expect(at(beatMs + 300)).toEqual(at(beatMs - 100))
      }
    },
  )

  const FRONT = ['front-1', 'front-2', 'front-3', 'front-4']
  const BACK = ['back-5', 'back-6', 'back-7', 'back-8']
  const LEFT = ['front-1', 'front-2', 'back-5', 'back-6']
  const RIGHT = ['front-3', 'front-4', 'back-7', 'back-8']
  const CENTRE = ['front-2', 'front-3', 'back-6', 'back-7']
  const ALL = [...FRONT, ...BACK]
  const HIT_MS = 1300

  /** Accent events, the light sets they may touch on 4+4 (any one of them) and the minimum share
   * of that set that must change. */
  const ACCENTS = {
    lift: { events: [{ at: HIT_MS, event: 'drum-kick' }], within: [ALL], share: 0.5 },
    fill: { events: [{ at: HIT_MS, event: 'drum-red' }], within: [FRONT, BACK], share: 0.5 },
    fillOnBeat: { events: [{ at: 2000, event: 'drum-red' }], within: [FRONT, BACK], share: 0.5 },
    fillHalves: { events: [{ at: HIT_MS, event: 'drum-red' }], within: [LEFT, RIGHT], share: 0.5 },
    sing: {
      events: [
        { at: HIT_MS, event: 'vocal-note' },
        { at: 2800, event: 'vocal-note-off' },
      ],
      within: [CENTRE],
      share: 1,
    },
    redDrum: { events: [{ at: HIT_MS, event: 'drum-red' }], within: [ALL], share: 1 },
    liftBack: { events: [{ at: HIT_MS, event: 'drum-kick' }], within: [BACK], share: 0.5 },
  } as const
  type Accent = keyof typeof ACCENTS

  const ACCENT_CASES: [string, Accent][] = [
    ['Warm_Automatic', 'lift'],
    ['Warm_Automatic', 'fill'],
    ['Cool_Automatic', 'lift'],
    ['Cool_Automatic', 'fill'],
    ['Warm_Manual', 'lift'],
    ['Warm_Manual', 'fill'],
    ['Warm_Manual', 'fillOnBeat'],
    ['Cool_Manual', 'fill'],
    ['Harmony', 'sing'],
    ['Verse', 'lift'],
    ['Verse', 'sing'],
    ['Chorus', 'fillHalves'],
    ['Chorus', 'sing'],
    ['Intro', 'lift'],
    ['Silhouettes', 'liftBack'],
    ['Flare_Fast', 'lift'],
    ['Flare_Slow', 'lift'],
    ['Sweep', 'lift'],
    ['BigRockEnding', 'lift'],
    ['Frenzy', 'lift'],
    ['Default', 'lift'],
    ['Dischord', 'redDrum'],
  ]

  it.each(ACCENT_CASES)(
    '%s answers the %s accent on its lights within 120 ms',
    async (cue, accent) => {
      const { events, within, share } = ACCENTS[accent]
      const hitMs = events[0].at
      const base = await run(cue, 3000)
      const hit = await run(cue, 3000, { scenario: [...events] })
      const changedAt = differences(base, hit)
      expect(changedAt(0, hitMs)).toEqual([])
      const first = timesIn([base, hit], hitMs, 3000).find((ms) => changedAt(ms, ms + 1).length > 0)
      expect(first).toBeDefined()
      expect(first! - hitMs).toBeLessThanOrEqual(120)
      const touched = new Set(changedAt(hitMs, hitMs + 300))
      const set = within.find((ids) => [...touched].every((id) => ids.includes(id)))
      expect(set).toBeDefined()
      expect(touched.size).toBeGreaterThanOrEqual(Math.ceil(set!.length * share))
    },
  )

  it.each(['Warm_Automatic', 'Cool_Automatic', 'Verse'])(
    '%s brightens lit lights in their own colour on a kick and leaves dark lights dark',
    async (cue) => {
      const base = await run(cue, 2000)
      const kick = await run(cue, 2000, { scenario: [{ at: HIT_MS, event: 'drum-kick' }] })
      const changedClass = timesIn([base, kick], HIT_MS, HIT_MS + 400).flatMap((ms) =>
        lightIds(kick).filter(
          (id) =>
            colourClass(stateAt(base, ms)?.lights[id]) !==
            colourClass(stateAt(kick, ms)?.lights[id]),
        ),
      )
      expect(changedClass).toEqual([])
    },
  )

  it('holds the singer on the centre lights through gaps shorter than a beat', async () => {
    const vocals: ScenarioEntry[] = [
      ...every('vocal-note', 1000, 200, 2000),
      ...every('vocal-note-off', 1100, 200, 2100),
      { at: 2300, event: 'vocal-note' },
      { at: 3000, event: 'vocal-note-off' },
    ]
    const timeline = await run('Verse', 4500, { front: 4, back: 0, scenario: vocals })
    const notWhite = timesIn([timeline], 1150, 3400).flatMap((ms) =>
      ['front-2', 'front-3']
        .filter((id) => colourClass(stateAt(timeline, ms)?.lights[id]) !== '111')
        .map((id) => `${id}@${ms}`),
    )
    expect(notWhite).toEqual([])
    const base = await run('Verse', 4500, { front: 4, back: 0 })
    expect(differences(base, timeline)(3900, 4500)).toEqual([])
  })

  it('keeps blue on alternate lights while the singer sings after Dischord', async () => {
    const vocals: ScenarioEntry[] = [
      { at: 300, cue: 'Silhouettes_Spotlight' },
      ...every('vocal-note', 1000, 400, 2600),
      ...every('vocal-note-off', 1100, 400, 2700),
    ]
    const timeline = await run('Dischord', 4000, { scenario: vocals })
    const odd = ['front-1', 'front-3', 'back-5', 'back-7']
    const dropped = timesIn([timeline], 1150, 2800).flatMap((ms) =>
      odd
        .filter((id) => {
          const light = stateAt(timeline, ms)?.lights[id]
          return !isLit(light) || light.blue === 0
        })
        .map((id) => `${id}@${ms}`),
    )
    expect(dropped).toEqual([])
    const after = stateAt(timeline, 3800)!
    expect(odd.filter((id) => (after.lights[id]?.blue ?? 0) > 0)).toEqual([])
  })

  it('Searchlights fills one side with red on a crash cymbal on an 8+8 rig', async () => {
    const options = { front: 8, back: 8 }
    const events: ScenarioEntry[] = [{ at: HIT_MS, event: 'drum-green-cymbal' }]
    const base = await run('Searchlights', 2000, options)
    const crash = await run('Searchlights', 2000, { ...options, scenario: events })
    const touched = new Set(differences(base, crash)(HIT_MS, HIT_MS + 300))
    const rows = [crash.lightOrder.front, crash.lightOrder.back]
    expect(
      rows.some((row) => touched.size === row.length && row.every((id) => touched.has(id))),
    ).toBe(true)
  })

  it('Searchlights ignores the hi-hat on the yellow cymbal', async () => {
    const base = await run('Searchlights', 2500)
    const hats = await run('Searchlights', 2500, {
      scenario: every('drum-yellow-cymbal', 1000, 150, 2000),
    })
    expect(differences(base, hats)(0, 2500)).toEqual([])
  })

  it('Default blinks yellow over the rig on the red drum at Small venues', async () => {
    const base = await run('Default', 2000, { venue: 'Small' })
    const hit = await run('Default', 2000, {
      venue: 'Small',
      scenario: [{ at: HIT_MS, event: 'drum-red' }],
    })
    expect(new Set(differences(base, hit)(HIT_MS, HIT_MS + 200)).size).toBe(ALL.length)
  })

  it.each([
    ['Cool_Automatic', 'cyan', '011'],
    ['Verse', 'white', '111'],
  ])('%s shows %s where its two splits overlap', async (cue, _name, sum) => {
    const timeline = await run(cue, 4000, { front: 4, back: 0 })
    const crossings = timeline.samples.flatMap((sample) =>
      lightIds(timeline).filter((id) => {
        const light = sample.lights[id]
        return colourClass(light) === sum
      }),
    )
    expect(new Set(crossings).size).toBeGreaterThan(1)
  })

  it('records a lit Stomp for Silhouettes Spotlight to show in white', async () => {
    const white = (timeline: SimTimeline, fromMs: number): boolean =>
      timeline.samples
        .filter((sample) => sample.timeMs >= fromMs)
        .some((sample) =>
          lightIds(timeline).some((id) => {
            const light = sample.lights[id]
            return isLit(light) && rgbOf(light) === '255,255,255'
          }),
        )
    const lit = await run('Stomp', 2500, {
      scenario: [{ at: 1000, cue: 'Silhouettes_Spotlight' }],
    })
    const dark = await run('Stomp', 2500, {
      scenario: [
        { at: 300, event: 'keyframe-next' },
        { at: 1000, cue: 'Silhouettes_Spotlight' },
      ],
    })
    expect(white(lit, 1300)).toBe(true)
    expect(white(dark, 1300)).toBe(false)
  })
})
