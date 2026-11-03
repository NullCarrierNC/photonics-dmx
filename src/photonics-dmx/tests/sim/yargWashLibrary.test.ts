import * as fs from 'fs'
import * as path from 'path'
import { describe, expect, it, jest } from '@jest/globals'
import { CueSimulator } from '../../sim/CueSimulator'
import type { ScenarioEntry, SimLightSample, SimTimeline, VenueSize } from '../../sim/types'

jest.setTimeout(60000)

const LIBRARY = 'yarg-wash'
const WASH_FILE = path.resolve(
  __dirname,
  '../../../../resources/defaults/node-data/cues/yarg/yarg-wash.json',
)
const BEAT_MS = 500
const MEASURE_MS = 4 * BEAT_MS
const RUN_MS = 6000

type Rgb = [number, number, number]
type Rig = '4+4' | '4+0'

/** Cues driven by the beat grid and the band, everything but the self-driven cues. */
const GRID_CUES = [
  'Intro',
  'Silhouettes',
  'Flare_Fast',
  'Flare_Slow',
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
const CUE_TYPES = [...GRID_CUES, 'Menu', 'Score', 'Fallback']
const VENUE_CUES = new Set(['Score', 'Harmony', 'Sweep', 'Default', 'Frenzy'])
const KEYFRAME_CUES = new Set(['Warm_Manual', 'Cool_Manual', 'Default', 'Stomp', 'Dischord'])
/** The two cues that may change every half beat. */
const HALF_BEAT_CUES = new Set(['BigRockEnding', 'Frenzy'])
/** Cues that breathe once a measure, so their slowest move spans most of a beat. */
const BREATH_CUES = new Set(['Intro', 'Silhouettes', 'Silhouettes_Spotlight'])
/** Cues whose bed pops on every beat. */
const POP_CUES = ['Flare_Fast', 'Flare_Slow', 'Harmony', 'Verse', 'Chorus']
/** Cues the kick lifts. */
const LIFT_CUES = [
  'Intro',
  'Silhouettes',
  'Warm_Automatic',
  'Cool_Automatic',
  'Warm_Manual',
  'Cool_Manual',
  'Default',
  'Stomp',
  'Dischord',
  'Searchlights',
  'Sweep',
  'BigRockEnding',
  'Frenzy',
]

type Selection = 'all' | 'rowA' | 'rowB' | 'odd'

const every = (ms: number, from: number, until: number, step: Omit<ScenarioEntry, 'at'>) =>
  Array.from({ length: Math.floor((until - from) / ms) }, (_, i) => ({
    at: from + i * ms,
    ...step,
  }))

/** The keyframes a keyframe cue needs, one per beat. */
function baseScenario(cue: string): ScenarioEntry[] {
  return KEYFRAME_CUES.has(cue) ? every(BEAT_MS, BEAT_MS, RUN_MS, { event: 'keyframe-next' }) : []
}

/** Vocal notes of 150 ms with 100 ms gaps from `from`, then one note held to `until`. */
const flickeringVocals = (from: number, until: number): ScenarioEntry[] => [
  ...every(250, from, from + 1000, {}).flatMap(({ at }) => [
    { at, event: 'vocal-note' },
    { at: at + 150, event: 'vocal-note-off' },
  ]),
  { at: from + 1000, event: 'vocal-note' },
  { at: until, event: 'vocal-note-off' },
]

/** Kicks on 1 and 3, snares on 2 and 4, two cymbals and flickering vocals. */
function bandScenario(cue: string): ScenarioEntry[] {
  return [
    ...baseScenario(cue),
    ...every(1000, 1000, RUN_MS, { event: 'drum-kick' }),
    ...every(1000, 500, RUN_MS, { event: 'drum-red' }),
    ...flickeringVocals(2000, 4500),
    { at: 2000, event: 'drum-yellow-cymbal' },
    { at: 4000, event: 'drum-green-cymbal' },
  ]
}

async function simulate(
  cue: string,
  scenario: ScenarioEntry[],
  {
    rig = '4+4',
    venue = 'Large',
    durationMs = RUN_MS,
    library = LIBRARY,
  }: Partial<{ rig: Rig; venue: VenueSize; durationMs: number; library: string }> = {},
): Promise<SimTimeline> {
  const [frontCount, backCount] = rig.split('+').map(Number)
  const sim = await CueSimulator.create({
    library,
    frontCount,
    backCount,
    bpm: 120,
    venue,
    sampleIntervalMs: 10,
  })
  try {
    sim.setCue(cue)
    sim.loadScenario(scenario)
    return await sim.run(durationMs)
  } finally {
    sim.dispose()
  }
}

const display = (light: SimLightSample | null | undefined): Rgb => {
  if (!light) return [0, 0, 0]
  const factor = (light.intensity / 255) * light.opacity
  return [light.red * factor, light.green * factor, light.blue * factor].map(Math.round) as Rgb
}

const lightIds = (timeline: SimTimeline): string[] => [
  ...timeline.lightOrder.front,
  ...timeline.lightOrder.back,
]

const isDark = (colour: Rgb): boolean => Math.max(...colour) < 12
const distance = (a: Rgb, b: Rgb): number =>
  Math.max(...a.map((value, i) => Math.abs(value - b[i])))
const colourAt = (timeline: SimTimeline, id: string, ms: number): Rgb =>
  display(timeline.samples.filter((sample) => sample.timeMs <= ms).at(-1)?.lights[id])
/** How bright a light reads: its brightest displayed channel. */
const levelAt = (timeline: SimTimeline, id: string, ms: number): number =>
  Math.max(...colourAt(timeline, id, ms))

/** A lit colour's hue in degrees, or null for a dark or white light. */
function hueOf(colour: Rgb): number | null {
  if (isDark(colour)) return null
  const top = Math.max(...colour)
  const [r, g, b] = colour.map((value) => value / top)
  const low = Math.min(r, g, b)
  if (low > 0.6) return null
  const [cr, cg, cb] = [r - low, g - low, b - low]
  const peak = Math.max(cr, cg, cb)
  return peak === cr
    ? (60 * ((cg - cb) / peak) + 360) % 360
    : peak === cg
      ? 60 * ((cb - cr) / peak) + 120
      : 60 * ((cr - cg) / peak) + 240
}

/** The colour family a light reads as: dark, white, or a hue band. */
function colourClass(colour: Rgb): string {
  if (isDark(colour)) return 'dark'
  const hue = hueOf(colour)
  if (hue === null) return 'white'
  const bands: [number, string][] = [
    [20, 'red'],
    [45, 'orange'],
    [75, 'yellow'],
    [150, 'green'],
    [200, 'cyan'],
    [270, 'blue'],
    [330, 'magenta'],
  ]
  return bands.find(([edge]) => hue < edge)?.[1] ?? 'red'
}

/** When a light settles on a new colour family, for runs of at least 80 ms. */
function classChanges(timeline: SimTimeline, id: string): number[] {
  const { samples } = timeline
  const runs: { atMs: number; cls: string }[] = []
  let start = 0
  for (let i = 1; i <= samples.length; i++) {
    const cls = colourClass(display(samples[start].lights[id]))
    if (i < samples.length && colourClass(display(samples[i].lights[id])) === cls) continue
    const end = i < samples.length ? samples[i].timeMs : timeline.durationMs
    if (end - samples[start].timeMs >= 80 && runs.at(-1)?.cls !== cls) {
      runs.push({ atMs: samples[start].timeMs, cls })
    }
    start = i
  }
  return runs.slice(1).map(({ atMs }) => atMs)
}

/** The times any light moved more than 20 on a channel from where it last moved. */
function changeTimes(timeline: SimTimeline, fromMs: number): number[] {
  const times = new Set<number>()
  for (const id of lightIds(timeline)) {
    let ref: Rgb | null = null
    for (const sample of timeline.samples) {
      const colour = display(sample.lights[id])
      if (sample.timeMs < fromMs || ref === null) {
        ref = colour
        continue
      }
      if (distance(colour, ref) > 20) {
        times.add(sample.timeMs)
        ref = colour
      }
    }
  }
  return [...times].sort((a, b) => a - b)
}

function selectionIds(timeline: SimTimeline, selection: Selection): string[] {
  const { front, back } = timeline.lightOrder
  const rows = back.length > 0 ? [front, back] : [front.slice(0, 2), front.slice(2)]
  switch (selection) {
    case 'all':
      return [...front, ...back]
    case 'rowA':
      return rows[0]
    case 'rowB':
      return rows[1]
    case 'odd':
      return [front, back].flatMap((row) => row.filter((_, i) => i % 2 === 0))
  }
}

const runsFor = (cues: string[], rigs: Rig[] = ['4+4', '4+0']) =>
  cues.flatMap((cue) =>
    rigs.flatMap((rig) =>
      (VENUE_CUES.has(cue) ? ['Large', 'Small'] : ['Large']).map(
        (venue): [string, Rig, VenueSize] => [cue, rig, venue as VenueSize],
      ),
    ),
  )

describe('Wash YARG library', () => {
  const file: { group: { id: string }; cues: { cueType: string; style: string }[] } = JSON.parse(
    fs.readFileSync(WASH_FILE, 'utf8'),
  )

  it('ships every non-strobe cue type but star power, plus Verse and Chorus, all primary', () => {
    expect(file.group.id).toBe(LIBRARY)
    expect(file.cues.map(({ cueType }) => cueType).sort()).toEqual([...CUE_TYPES].sort())
    expect(file.cues.every(({ style }) => style === 'primary')).toBe(true)
  })

  it.each(CUE_TYPES)('%s lights the rig within 2 s on 4+4', async (cue) => {
    const timeline = await simulate(cue, bandScenario(cue), { durationMs: 2000 })
    const lit = timeline.samples.some((sample) =>
      lightIds(timeline).some((id) => !isDark(display(sample.lights[id]))),
    )
    expect(lit).toBe(true)
  })

  it.each(runsFor(GRID_CUES))(
    '%s on %s at a %s venue keeps moving with beats only',
    async (cue, rig, venue) => {
      const timeline = await simulate(cue, baseScenario(cue), { rig, venue, durationMs: 4000 })
      const times = [1000, ...changeTimes(timeline, 1000), 4000]
      const gaps = times.slice(1).map((at, i) => at - times[i])
      expect(Math.max(...gaps)).toBeLessThanOrEqual(BREATH_CUES.has(cue) ? 900 : 600)
    },
  )

  it.each(runsFor(GRID_CUES))(
    '%s on %s at a %s venue changes colour family at most twice a beat with the band',
    async (cue, rig, venue) => {
      const timeline = await simulate(cue, bandScenario(cue), { rig, venue })
      const limit = HALF_BEAT_CUES.has(cue) ? 4 : 2
      const busy = lightIds(timeline).flatMap((id) => {
        const changes = classChanges(timeline, id)
        return every(BEAT_MS, BEAT_MS, RUN_MS, {})
          .map(({ at }) => ({
            at,
            count: changes.filter((ms) => ms >= at && ms < at + BEAT_MS).length,
          }))
          .filter(({ count }) => count > limit)
          .map(({ at, count }) => `${id} ${count} changes from ${at} ms`)
      })
      expect(busy).toEqual([])
    },
  )

  describe('beat pop', () => {
    it.each(POP_CUES)(
      '%s is full on the beat, back at rest within 150 ms and steady until the next beat',
      async (cue) => {
        const timeline = await simulate(cue, [], { durationMs: 3200 })
        const id = 'back-8'
        const level = (ms: number) => Math.max(...colourAt(timeline, id, ms))
        for (const beat of [1500, 2500]) {
          const rest = level(beat - 20)
          const peak = level(beat + 30)
          expect(peak).toBeGreaterThan(rest * 1.3)
          expect(level(beat + 160)).toBeLessThanOrEqual(rest + 4)
          for (let ms = beat + 160; ms < beat + BEAT_MS - 20; ms += 20) {
            expect(Math.abs(level(ms) - rest)).toBeLessThanOrEqual(4)
          }
        }
      },
    )
  })

  describe('kick lift', () => {
    const runs = LIFT_CUES.flatMap((cue) =>
      (['4+4', '4+0'] as Rig[]).map((rig): [string, Rig] => [cue, rig]),
    )

    it.each(runs)(
      '%s on %s brightens the lit lights in their own colour within 120 ms and leaves dark lights dark',
      async (cue, rig) => {
        const hitAt = 1250
        const base = baseScenario(cue)
        const opts = { rig, durationMs: 1700 }
        const plain = await simulate(cue, base, opts)
        const played = await simulate(cue, [...base, { at: hitAt, event: 'drum-kick' }], opts)
        const ids = lightIds(played)
        const lifted = ids.some((id) => {
          const a = colourAt(played, id, hitAt + 100)
          const b = colourAt(plain, id, hitAt + 100)
          return Math.max(...a) >= Math.max(...b) + 20
        })
        expect(lifted).toBe(true)
        for (const id of ids) {
          for (let ms = hitAt; ms <= hitAt + 400; ms += 20) {
            const a = colourAt(played, id, ms)
            const b = colourAt(plain, id, ms)
            const [hueA, hueB] = [hueOf(a), hueOf(b)]
            if (isDark(b)) expect(isDark(a)).toBe(true)
            else if (hueA !== null && hueB !== null && Math.max(...b) > 40) {
              expect(Math.abs(hueA - hueB)).toBeLessThanOrEqual(6)
            }
          }
        }
      },
    )
  })

  describe('snare', () => {
    const SNARES: [string, VenueSize, Selection][] = [
      ['Default', 'Large', 'all'],
      ['Default', 'Small', 'rowA'],
      ['Stomp', 'Large', 'all'],
      ['Dischord', 'Large', 'all'],
    ]

    it.each(SNARES)('%s at a %s venue answers the snare within 120 ms', async (cue, venue, sel) => {
      const hitAt = 1250
      const base = baseScenario(cue)
      const opts = { venue, durationMs: 1700 }
      const plain = await simulate(cue, base, opts)
      const played = await simulate(cue, [...base, { at: hitAt, event: 'drum-red' }], opts)
      const moved = selectionIds(played, sel).some(
        (id) => distance(colourAt(played, id, hitAt + 100), colourAt(plain, id, hitAt + 100)) >= 24,
      )
      expect(moved).toBe(true)
    })
  })

  describe('Stomp phase', () => {
    /** Lit or dark across the rig in the middle of each beat, with a keyframe on every beat. */
    const phases = async (library: string, rig: Rig): Promise<string[]> => {
      const keyframes = every(BEAT_MS, 0, 3000, { event: 'keyframe-next' })
      const timeline = await simulate('Stomp', keyframes, { rig, library, durationMs: 3000 })
      const ids = lightIds(timeline)
      return every(BEAT_MS, BEAT_MS / 2, 3000, {}).map(({ at }) => {
        const mean = ids.reduce((sum, id) => sum + levelAt(timeline, id, at), 0) / ids.length
        return mean > 90 ? 'lit' : 'dark'
      })
    }

    it.each(['4+4', '4+0'] as Rig[])(
      'on %s takes a keyframe on its first frame as the first toggle, as the Stage Kit does',
      async (rig) => {
        const wash = await phases(LIBRARY, rig)
        expect(wash.slice(0, 2)).toEqual(['dark', 'lit'])
        expect(wash).toEqual(await phases('yarg-stagekit', rig))
      },
    )
  })

  describe('vocal hold', () => {
    const HOLDS: [string, VenueSize][] = [
      ['Verse', 'Large'],
      ['Chorus', 'Large'],
      ['Harmony', 'Large'],
      ['Harmony', 'Small'],
      ['Silhouettes_Spotlight', 'Large'],
    ]

    it.each(HOLDS)(
      '%s at a %s venue holds the front steady through a flickering vocal and lets go two beats after it',
      async (cue, venue) => {
        const timeline = await simulate(cue, flickeringVocals(1200, 3000), {
          venue,
          durationMs: 4600,
        })
        const id = 'front-2'
        const held = colourAt(timeline, id, 1400)
        expect(Math.max(...held)).toBeGreaterThanOrEqual(170)
        for (let ms = 1400; ms <= 3000 + 2 * BEAT_MS - 20; ms += 20) {
          expect(distance(colourAt(timeline, id, ms), held)).toBeLessThanOrEqual(6)
        }
        expect(Math.max(...colourAt(timeline, id, 3000 + 2 * BEAT_MS + 300))).toBeLessThan(150)
      },
    )
  })

  describe('measure against beat', () => {
    it.each(['Intro', 'Silhouettes', 'Silhouettes_Spotlight'])(
      '%s swells over the measure and rests between swells',
      async (cue) => {
        const timeline = await simulate(cue, [], { durationMs: 4600 })
        const id = 'back-8'
        const level = (ms: number) => Math.max(...colourAt(timeline, id, ms))
        const rest = level(MEASURE_MS - 20)
        expect(level(MEASURE_MS + 800)).toBeGreaterThan(rest * 2)
        expect(level(MEASURE_MS + 1900)).toBeLessThan(rest * 1.3)
        expect(Math.abs(level(MEASURE_MS - 300) - rest)).toBeLessThanOrEqual(8)
      },
    )

    it.each(['Verse', 'Chorus'])(
      '%s swaps the row colours on the measure and keeps them over the beats',
      async (cue) => {
        const timeline = await simulate(cue, [], { durationMs: 4600 })
        const families = [600, 1100, 1600, 2400, 2900, 3400].map((ms) =>
          colourClass(colourAt(timeline, 'front-1', ms)),
        )
        expect(new Set(families.slice(0, 3)).size).toBe(1)
        expect(new Set(families.slice(3)).size).toBe(1)
        expect(families[3]).not.toBe(families[0])
      },
    )
  })

  describe('beat and keyframe motion', () => {
    it.each(['Warm_Automatic', 'Cool_Automatic'])(
      '%s swaps the row colours on the first beat and every beat after',
      async (cue) => {
        const timeline = await simulate(cue, [], { durationMs: 2600 })
        const families = [400, 800, 1300, 1800, 2300].map((ms) => [
          colourClass(colourAt(timeline, 'front-1', ms)),
          colourClass(colourAt(timeline, 'back-5', ms)),
        ])
        families.forEach(([front, back], i) => {
          expect(front).not.toBe(back)
          if (i > 0) expect(front).toBe(families[i - 1][1])
        })
      },
    )

    it.each(['Warm_Manual', 'Cool_Manual'])(
      '%s repaints the front on each keyframe and the back half a beat later',
      async (cue) => {
        const keyframes = [1000, 2000, 3000].map((at) => ({ at, event: 'keyframe-next' }))
        const timeline = await simulate(cue, keyframes, { durationMs: 3600 })
        for (const at of [1000, 2000, 3000]) {
          const before = [
            colourClass(colourAt(timeline, 'front-1', at - 20)),
            colourClass(colourAt(timeline, 'back-5', at - 20)),
          ]
          expect(before[0]).toBe(before[1])
          expect(colourClass(colourAt(timeline, 'front-1', at + 200))).not.toBe(before[0])
          expect(colourClass(colourAt(timeline, 'back-5', at + 200))).toBe(before[1])
          expect(colourClass(colourAt(timeline, 'back-5', at + 450))).not.toBe(before[1])
        }
      },
    )

    it('Searchlights moves its lit zone round the rig one step a beat', async () => {
      const timeline = await simulate('Searchlights', [], { durationMs: 2600 })
      const brightest = (ms: number) =>
        lightIds(timeline)
          .filter((id) => colourClass(colourAt(timeline, id, ms)) === 'red')
          .sort()
      expect(brightest(300)).toEqual(['front-1', 'front-2'])
      expect(brightest(800)).toEqual(['front-3', 'front-4'])
      expect(brightest(1300)).toEqual(['back-7', 'back-8'])
      expect(brightest(1800)).toEqual(['back-5', 'back-6'])
      expect(brightest(2300)).toEqual(['front-1', 'front-2'])
    })
  })

  describe('Stomp and Silhouettes Spotlight', () => {
    const spotlightAfterStomp = async (keyframes: number[]): Promise<Rgb> => {
      const timeline = await simulate(
        'Stomp',
        [
          ...keyframes.map((at) => ({ at, event: 'keyframe-next' })),
          { at: 2000, cue: 'Silhouettes_Spotlight' },
        ],
        { durationMs: 3500 },
      )
      return display(timeline.samples.at(-1)?.lights['front-1'])
    }

    it('shows a white wash after Stomp ends lit', async () => {
      const colour = await spotlightAfterStomp([])
      expect(Math.min(...colour)).toBeGreaterThan(40)
    })

    it('stays dark after Stomp ends dark, even for the vocals', async () => {
      const timeline = await simulate(
        'Stomp',
        [
          { at: 1000, event: 'keyframe-next' },
          { at: 2000, cue: 'Silhouettes_Spotlight' },
          { at: 2500, event: 'vocal-note' },
        ],
        { durationMs: 3500 },
      )
      const lit = timeline.samples
        .filter((sample) => sample.timeMs > 2300)
        .some((sample) => lightIds(timeline).some((id) => !isDark(display(sample.lights[id]))))
      expect(lit).toBe(false)
    })

    it('adds blue on every other light for the vocals after Dischord', async () => {
      const timeline = await simulate(
        'Dischord',
        [{ at: 500, cue: 'Silhouettes_Spotlight' }, ...flickeringVocals(1500, 2500)],
        { durationMs: 3000 },
      )
      const odd = selectionIds(timeline, 'odd')
      const blue = lightIds(timeline).filter(
        (id) => colourClass(colourAt(timeline, id, 2200)) === 'blue',
      )
      expect(blue.sort()).toEqual(odd.sort())
    })
  })
})
