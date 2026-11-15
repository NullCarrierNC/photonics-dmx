import * as fs from 'fs'
import * as path from 'path'
import { describe, expect, it, jest } from '@jest/globals'
import { CueSimulator } from '../../sim/CueSimulator'
import type { ScenarioEntry, SimLightSample, SimTimeline, VenueSize } from '../../sim/types'

// Each case loads the library and runs a few seconds of virtual time.
jest.setTimeout(60000)

const LIBRARY = path.resolve(
  __dirname,
  '../../../../resources/defaults/node-data/cues/yarg/yarg-sweeps.json',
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

/** Cues that launch a comet on every beat. */
const BEAT_CUES = [
  'Warm_Automatic',
  'Cool_Automatic',
  'Searchlights',
  'Sweep',
  'BigRockEnding',
  'Frenzy',
  'Dischord',
]

/** Cues that launch their comet on every measure. */
const MEASURE_CUES = [
  'Intro',
  'Silhouettes',
  'Flare_Slow',
  'Flare_Fast',
  'Verse',
  'Chorus',
  'Harmony',
]

/** Cues the keyframes drive. */
const KEYFRAME_CUES = ['Warm_Manual', 'Cool_Manual', 'Default', 'Stomp']

/** Cues that run on the clock alone. */
const CLOCK_CUES = ['Menu', 'Score', 'Fallback']

/** The base runs play at 100 BPM, in full time. */
const BPM = 100
const BEAT_MS = 60000 / BPM
/** A fast song: from 110 BPM the library runs in half time. */
const HALF_BPM = 132
const HALF_BEAT_MS = 60000 / HALF_BPM

type Rig = [number, number]

interface RunOptions {
  /** The library to run, the Sweeps library by default. */
  library?: string
  front?: number
  back?: number
  venue?: VenueSize
  bpm?: number
  scenario?: ScenarioEntry[]
}

const timelines = new Map<string, Promise<SimTimeline>>()

/** Runs a cue once per distinct set of options. */
function run(cue: string, ms: number, options: RunOptions = {}): Promise<SimTimeline> {
  const key = JSON.stringify([cue, ms, options])
  let timeline = timelines.get(key)
  if (!timeline) {
    timeline = simulate(cue, ms, options)
    timelines.set(key, timeline)
  }
  return timeline
}

async function simulate(cue: string, ms: number, options: RunOptions): Promise<SimTimeline> {
  const sim = await CueSimulator.create({
    library: options.library ?? 'yarg-sweeps',
    frontCount: options.front ?? 4,
    backCount: options.back ?? 4,
    bpm: options.bpm ?? BPM,
    venue: options.venue ?? 'Large',
    sampleIntervalMs: 25,
  })
  try {
    sim.setCue(cue)
    if (options.scenario) sim.loadScenario(options.scenario)
    return await sim.run(ms)
  } finally {
    sim.dispose()
  }
}

const lightIds = (timeline: SimTimeline): string[] => [
  ...timeline.lightOrder.front,
  ...timeline.lightOrder.back,
]

/** The colour a light shows: rgb scaled by intensity and opacity. */
function shown(light: SimLightSample | null | undefined): [number, number, number] {
  if (!light) return [0, 0, 0]
  const scale = (light.intensity / 255) * light.opacity
  return [light.red * scale, light.green * scale, light.blue * scale]
}

const level = (light: SimLightSample | null | undefined): number => Math.max(...shown(light))

/**
 * The colour class a light shows: off, or the channels lit above `share` of the brightest. The
 * default share names every mix, a higher one names the colour a blend leans to.
 */
function colourClass(light: SimLightSample | null | undefined, share = 0.45): string {
  const rgb = shown(light)
  const top = Math.max(...rgb)
  if (top < 12) return 'off'
  return rgb.map((channel, i) => (channel > top * share ? 'rgb'[i] : '')).join('')
}

/** Whether two samples of a light look different on the rig. */
function looksDifferent(
  a: SimLightSample | null | undefined,
  b: SimLightSample | null | undefined,
): boolean {
  const [x, y] = [shown(a), shown(b)]
  return x.some((channel, i) => Math.abs(channel - y[i]) >= 20)
}

/** Whether a light reads at least 15 percent brighter or darker on some channel. */
function brightnessMoved(
  a: SimLightSample | null | undefined,
  b: SimLightSample | null | undefined,
): boolean {
  const [x, y] = [shown(a), shown(b)]
  return x.some(
    (channel, i) => Math.abs(channel - y[i]) >= Math.max(6, 0.15 * Math.max(channel, y[i])),
  )
}

/** The timeline on a 25 ms grid: the recorder keeps a row only when something changed. */
function everySample(timeline: SimTimeline): SimTimeline['samples'] {
  const out: SimTimeline['samples'] = []
  const end = timeline.samples.at(-1)!.timeMs
  let next = 0
  for (let t = 0; t <= end; t += 25) {
    while (next + 1 < timeline.samples.length && timeline.samples[next + 1].timeMs <= t) next++
    out.push({ ...timeline.samples[next], timeMs: t })
  }
  return out
}

/** Times at which any light looks different from the sample before. */
function changeTimes(timeline: SimTimeline): number[] {
  const ids = lightIds(timeline)
  return timeline.samples
    .filter(
      (sample, i) =>
        i > 0 &&
        ids.some((id) => looksDifferent(sample.lights[id], timeline.samples[i - 1].lights[id])),
    )
    .map((sample) => sample.timeMs)
}

/**
 * The most times one light changes colour class inside one beat. A class is the colour a light
 * leans to and counts once it holds for five samples (125 ms), so the blend two crossing comets
 * pass through is not a change, and white (the kick lift on a mix) is not a class of its own.
 */
function mostClassChangesPerBeat(timeline: SimTimeline, beatMs = BEAT_MS): number {
  let most = 0
  const samples = everySample(timeline)
  for (const id of lightIds(timeline)) {
    const classes = samples.map((sample) => colourClass(sample.lights[id], 0.75))
    const changes: number[] = []
    let current: string | undefined
    for (let i = 0; i + 4 < classes.length; i++) {
      const cls = classes[i]
      if (cls === 'rgb' || new Set(classes.slice(i, i + 5)).size !== 1) continue
      if (current !== undefined && cls !== current) changes.push(samples[i].timeMs)
      current = cls
    }
    const end = samples.at(-1)!.timeMs
    for (let start = beatMs; start < end; start += beatMs) {
      most = Math.max(most, changes.filter((t) => t >= start && t < start + beatMs).length)
    }
  }
  return most
}

/**
 * When each of `ids` in turn rises to `cls` at `minLevel` or more inside [from, to), each light
 * after the one before it, so the tail of an earlier comet is not taken for this one.
 */
function firstLit(
  timeline: SimTimeline,
  ids: string[],
  cls: string,
  from: number,
  to: number,
  minLevel = 130,
): (number | undefined)[] {
  const samples = everySample(timeline)
  const bright = (sample: SimTimeline['samples'][number], id: string): boolean =>
    colourClass(sample.lights[id]) === cls && level(sample.lights[id]) >= minLevel
  let after = from
  return ids.map((id) => {
    const t = samples.find(
      (sample, i) =>
        sample.timeMs >= after &&
        sample.timeMs < to &&
        bright(sample, id) &&
        (i === 0 || !bright(samples[i - 1], id)),
    )?.timeMs
    if (t !== undefined) after = t
    return t
  })
}

/** Whether the times are all present, in order, and spread over at least `spanMs`. */
function travels(times: (number | undefined)[], spanMs: number): boolean {
  if (times.some((t) => t === undefined)) return false
  const t = times as number[]
  return t.every((x, i) => i === 0 || x >= t[i - 1]) && t.at(-1)! - t[0] >= spanMs
}

/** Keyframes on the beat, as YARG sends them. */
const keyframes = (count: number, first = BEAT_MS + 10, beatMs = BEAT_MS): ScenarioEntry[] =>
  Array.from({ length: count }, (_, i) => ({
    at: Math.round(first + i * beatMs),
    event: 'keyframe-next',
  }))

const SCENARIOS: Record<string, ScenarioEntry[]> = {
  Default: [...keyframes(3), { at: 700, event: 'drum-red' }],
  Stomp: keyframes(3),
  Warm_Manual: keyframes(3),
  Cool_Manual: keyframes(3),
  Dischord: [...keyframes(3), { at: 700, event: 'drum-red' }],
  Silhouettes_Spotlight: [
    { at: 0, cue: 'Dischord' },
    { at: 300, cue: 'Silhouettes_Spotlight' },
    { at: 900, event: 'drum-red' },
  ],
}

/** Where an accent lands: the whole rig, the lead row, the answer row or every other light. */
type Selection = 'all' | 'lead' | 'answer' | 'even'

function selectionOf(timeline: SimTimeline, selection: Selection): string[] {
  const { front, back } = timeline.lightOrder
  const half = Math.floor(front.length / 2)
  switch (selection) {
    case 'all':
      return [...front, ...back]
    case 'lead':
      return back.length ? front : front.slice(0, half)
    case 'answer':
      return back.length ? back : front.slice(front.length - half)
    case 'even':
      return [...front, ...back].filter((id) => Number(id.split('-')[1]) % 2 === 0)
  }
}

describe('yarg-sweeps library', () => {
  it('ships every lighting cue type of the Stage Kit except the strobes and star power, plus Verse and Chorus', () => {
    const file: { cues: { cueType: string }[] } = JSON.parse(fs.readFileSync(LIBRARY, 'utf8'))
    expect(file.cues.map((cue) => cue.cueType).sort()).toEqual([...CUE_TYPES].sort())
  })

  it.each(CUE_TYPES)('%s lights the stage within 2 seconds on 4+4', async (cue) => {
    const timeline = await run(cue, 2000, { scenario: SCENARIOS[cue] })
    const ids = lightIds(timeline)
    expect(timeline.samples.some((sample) => ids.some((id) => level(sample.lights[id]) > 0))).toBe(
      true,
    )
  })

  describe('driven by the song', () => {
    const rigs: Rig[] = [
      [4, 4],
      [4, 0],
    ]
    const RUN_MS = 12 * BEAT_MS
    const paced: [string, ScenarioEntry[] | undefined, number][] = [
      ...BEAT_CUES.map((cue): [string, undefined, number] => [cue, undefined, 1.2 * BEAT_MS]),
      ...MEASURE_CUES.map((cue): [string, undefined, number] => [cue, undefined, 4 * BEAT_MS]),
      ...KEYFRAME_CUES.map((cue): [string, ScenarioEntry[], number] => [
        cue,
        keyframes(11),
        1.2 * BEAT_MS,
      ]),
    ]

    describe.each(rigs)('on %i+%i', (front, back) => {
      it.each(paced)(
        '%s changes at least once in every window at 100 BPM',
        async (cue, scenario, windowMs) => {
          const changes = changeTimes(await run(cue, RUN_MS, { front, back, scenario }))
          for (let start = BEAT_MS; start + windowMs <= RUN_MS; start += 100) {
            expect([start, changes.some((t) => t > start && t <= start + windowMs)]).toEqual([
              start,
              true,
            ])
          }
        },
      )

      it.each(paced)(
        '%s changes no light colour more than twice per beat',
        async (cue, scenario) => {
          const timeline = await run(cue, RUN_MS, { front, back, scenario })
          expect(mostClassChangesPerBeat(timeline)).toBeLessThanOrEqual(2)
        },
      )
    })

    it.each([...BEAT_CUES, ...MEASURE_CUES, ...KEYFRAME_CUES])(
      '%s holds still with no beat, measure or keyframe',
      async (cue) => {
        const changes = changeTimes(await run(cue, 3000, { bpm: 0 }))
        expect(changes.filter((t) => t >= 1000)).toEqual([])
      },
    )

    it.each(CLOCK_CUES)('%s keeps moving with no song playing', async (cue) => {
      // Each sample is read against the one 100 ms before, so a lift that eases in over a few
      // samples counts.
      const timeline = await run(cue, 5000, { bpm: 0 })
      const samples = everySample(timeline)
      const ids = lightIds(timeline)
      const changes = samples
        .filter(
          (sample, i) =>
            i >= 4 &&
            ids.some((id) => brightnessMoved(sample.lights[id], samples[i - 4].lights[id])),
        )
        .map((sample) => sample.timeMs)
      for (let start = 500; start + 1000 <= 5000; start += 250) {
        expect([start, changes.some((t) => t > start && t <= start + 1000)]).toEqual([start, true])
      }
    })

    it.each(BEAT_CUES)('%s fires on the beat the cue starts with', async (cue) => {
      const timeline = await run(cue, 2000)
      const ids = lightIds(timeline)
      expect(
        timeline.samples.some(
          (sample) => sample.timeMs <= 150 && ids.some((id) => level(sample.lights[id]) >= 100),
        ),
      ).toBe(true)
    })
  })

  describe.each([
    ['Warm_Automatic', 'r', 4],
    ['Cool_Automatic', 'b', 4],
    ['Searchlights', 'rg', 0],
    ['Sweep', 'r', 0],
  ])('%s beat comet', (cue, cls, smallBack) => {
    it.each([
      [4, smallBack],
      [8, 8],
    ])('crosses left to right over at least 0.6 beat on %i+%i', async (front, back) => {
      const timeline = await run(cue, 5 * BEAT_MS, { front, back })
      for (const beat of [1, 2, 3].map((n) => n * BEAT_MS)) {
        const times = firstLit(timeline, timeline.lightOrder.front, cls, beat, beat + 1.4 * BEAT_MS)
        expect([beat, travels(times, 0.6 * BEAT_MS)]).toEqual([beat, true])
      }
    })
  })

  it.each(['Intro', 'Flare_Slow'])('%s measure comet takes 2 beats to cross', async (cue) => {
    const timeline = await run(cue, 8 * BEAT_MS, { front: 4, back: 0 })
    const cls = cue === 'Intro' ? 'g' : 'rgb'
    const times = firstLit(timeline, timeline.lightOrder.front, cls, 4 * BEAT_MS, 8 * BEAT_MS)
    expect(travels(times, 1.2 * BEAT_MS)).toBe(true)
  })

  it('runs the Sweep comet one way for a measure and back the next', async () => {
    const timeline = await run('Sweep', 8 * BEAT_MS, { front: 4, back: 0 })
    const order = timeline.lightOrder.front
    const window = 1.4 * BEAT_MS
    for (const beat of [0, 1, 2, 3].map((n) => n * BEAT_MS)) {
      expect(travels(firstLit(timeline, order, 'r', beat, beat + window), 0.6 * BEAT_MS)).toBe(true)
    }
    for (const beat of [5, 6].map((n) => n * BEAT_MS)) {
      const back = [...order].reverse()
      expect(travels(firstLit(timeline, back, 'r', beat, beat + window), 0.6 * BEAT_MS)).toBe(true)
    }
  })

  it('steps the Small venue Sweep through yellow, blue and green per measure', async () => {
    // The second beat of each measure, clear of the turn.
    const timeline = await run('Sweep', 12 * BEAT_MS, { front: 4, back: 0, venue: 'Small' })
    const head = timeline.lightOrder.front
    const beat = (n: number): [number, number] => [n * BEAT_MS, (n + 1) * BEAT_MS]
    expect(firstLit(timeline, head, 'rg', ...beat(1))[0]).toBeDefined()
    expect(firstLit(timeline, [...head].reverse(), 'b', ...beat(5))[0]).toBeDefined()
    expect(firstLit(timeline, head, 'g', ...beat(9))[0]).toBeDefined()
  })

  it('runs the Dischord measure comet green right to left along the back', async () => {
    const timeline = await run('Dischord', 6 * BEAT_MS)
    const back = [...timeline.lightOrder.back].reverse()
    expect(
      travels(firstLit(timeline, back, 'g', 4 * BEAT_MS, 6 * BEAT_MS, 150), 1.2 * BEAT_MS),
    ).toBe(true)
  })

  it('runs Frenzy along the front on the beat and back along the rear on the off-beat', async () => {
    // The launch counter steps red, blue, yellow, so the fourth beat is red and its off-beat blue.
    const timeline = await run('Frenzy', 5 * BEAT_MS)
    const [beat, offBeat] = [3 * BEAT_MS, 3.5 * BEAT_MS]
    const front = firstLit(timeline, timeline.lightOrder.front, 'r', beat, offBeat, 100)
    const back = firstLit(
      timeline,
      [...timeline.lightOrder.back].reverse(),
      'b',
      offBeat,
      offBeat + BEAT_MS,
      100,
    )
    expect(front[0]).toBeDefined()
    expect(travels(back, 0.6 * BEAT_MS)).toBe(true)
  })

  it('wipes Cool Manual green across a blue stage on each keyframe', async () => {
    const at = 2 * BEAT_MS + 10
    const timeline = await run('Cool_Manual', 4 * BEAT_MS, {
      front: 4,
      back: 0,
      scenario: keyframes(1, at),
    })
    const order = timeline.lightOrder.front
    expect(travels(firstLit(timeline, order, 'g', at, at + BEAT_MS), 0.6 * BEAT_MS)).toBe(true)
    const last = everySample(timeline).at(-1)!
    expect(order.map((id) => colourClass(last.lights[id]))).toEqual(order.map(() => 'b'))
  })

  it.each([
    [4, 4, 'answer'],
    [4, 0, 'all'],
  ] as const)(
    'sends a red Searchlights comet back from the right on a crash on %i+%i',
    async (front, back, rows) => {
      const at = 2 * BEAT_MS + 60
      const timeline = await run('Searchlights', 4 * BEAT_MS, {
        front,
        back,
        scenario: [{ at, event: 'drum-green-cymbal' }],
      })
      const lights = rows === 'answer' ? timeline.lightOrder.back : [...timeline.lightOrder.front]
      const times = firstLit(timeline, [...lights].reverse(), 'r', at, 4 * BEAT_MS, 100)
      expect(travels(times, 0.6 * BEAT_MS)).toBe(true)
    },
  )

  describe('band accents', () => {
    const AT = 2.5 * BEAT_MS
    const accents: [string, string, Selection, VenueSize, ScenarioEntry[]][] = [
      ['Warm_Automatic', 'drum-kick', 'all', 'Large', []],
      ['Warm_Automatic', 'drum-red', 'answer', 'Large', []],
      ['Warm_Automatic', 'vocal-note', 'lead', 'Large', []],
      ['Cool_Automatic', 'drum-red', 'answer', 'Large', []],
      ['Cool_Automatic', 'vocal-note', 'lead', 'Large', []],
      ['Intro', 'drum-kick', 'all', 'Large', []],
      ['Flare_Fast', 'drum-kick', 'all', 'Large', []],
      ['BigRockEnding', 'drum-kick', 'all', 'Large', []],
      ['Default', 'drum-kick', 'all', 'Large', []],
      ['Default', 'drum-red', 'even', 'Small', []],
      ['Searchlights', 'drum-blue-cymbal', 'answer', 'Large', []],
      ['Dischord', 'drum-red', 'answer', 'Large', []],
      ['Chorus', 'drum-red', 'answer', 'Large', []],
      ['Chorus', 'drum-kick', 'all', 'Large', []],
      ['Silhouettes_Spotlight', 'vocal-note', 'lead', 'Large', []],
      [
        'Silhouettes_Spotlight',
        'drum-red',
        'all',
        'Large',
        [
          { at: 0, cue: 'Intro' },
          { at: 300, cue: 'Silhouettes_Spotlight' },
        ],
      ],
    ]

    describe.each([
      [4, 4],
      [4, 0],
    ])('on %i+%i', (front, back) => {
      it.each(accents)(
        '%s answers %s on the %s lights within 120 ms',
        async (cue, event, selection, venue, before) => {
          const options = { front, back, venue }
          const quiet = await run(cue, AT + 150, { ...options, scenario: before })
          const played = await run(cue, AT + 150, {
            ...options,
            scenario: [...before, { at: AT, event }],
          })
          const ids = lightIds(played)
          const quietSamples = everySample(quiet)
          const changed = ids.filter((id) =>
            everySample(played).some(
              (sample, i) =>
                sample.timeMs >= AT &&
                sample.timeMs <= AT + 120 &&
                brightnessMoved(sample.lights[id], quietSamples[i].lights[id]),
            ),
          )
          expect(changed.length).toBeGreaterThan(0)
          const allowed = selectionOf(played, selection)
          expect(changed.filter((id) => !allowed.includes(id))).toEqual([])
        },
      )
    })

    it.each(['Verse', 'Chorus', 'Harmony'])(
      '%s runs a comet back along the rear on the beat after a vocal note',
      async (cue) => {
        const [note, beat] = [2.5 * BEAT_MS + 10, 3 * BEAT_MS]
        const quiet = await run(cue, 4 * BEAT_MS)
        const sung = await run(cue, 4 * BEAT_MS, { scenario: [{ at: note, event: 'vocal-note' }] })
        const back = sung.lightOrder.back
        const quietSamples = everySample(quiet)
        const moved = (from: number, to: number): string[] =>
          back.filter((id) =>
            everySample(sung).some(
              (sample, i) =>
                sample.timeMs >= from &&
                sample.timeMs < to &&
                brightnessMoved(sample.lights[id], quietSamples[i].lights[id]),
            ),
          )
        expect(moved(note, beat)).toEqual([])
        expect(moved(beat, beat + 125)).toEqual([back.at(-1)])
      },
    )
  })

  describe('vocal hold', () => {
    // Notes 100 ms long with 100 ms gaps, a quarter beat being 150 ms at 100 BPM, sung between
    // two measures so no measure comet runs.
    const first = 4 * BEAT_MS + 100
    const line: ScenarioEntry[] = Array.from({ length: 6 }, (_, i) => [
      { at: first + i * 200, event: 'vocal-note' },
      { at: first + 100 + i * 200, event: 'vocal-note-off' },
    ]).flat()
    const lastOff = first + 1100

    it('holds the Silhouettes Spotlight front steady through the gaps of a sung line', async () => {
      const timeline = await run('Silhouettes_Spotlight', 8 * BEAT_MS, { scenario: line })
      const front = timeline.lightOrder.front
      const levels = everySample(timeline)
        .filter((sample) => sample.timeMs >= first + 100 && sample.timeMs <= lastOff)
        .flatMap((sample) => front.map((id) => level(sample.lights[id])))
      expect(Math.min(...levels)).toBeGreaterThan(0.8 * Math.max(...levels))
    })

    it('lets the Silhouettes Spotlight front go a beat after the last note ends', async () => {
      const timeline = await run('Silhouettes_Spotlight', 8 * BEAT_MS, { scenario: line })
      const at = (t: number) => everySample(timeline).find((sample) => sample.timeMs >= t)!
      const front = timeline.lightOrder.front
      expect(front.every((id) => level(at(lastOff + 50).lights[id]) >= 60)).toBe(true)
      expect(front.every((id) => level(at(lastOff + BEAT_MS + 300).lights[id]) < 12)).toBe(true)
    })
  })

  describe('Stomp', () => {
    it.each([
      [4, 0],
      [4, 4],
    ])('wipes once per keyframe and holds between them on %i+%i', async (front, back) => {
      const [dark, red] = [1.5 * BEAT_MS, 3.5 * BEAT_MS]
      const timeline = await run('Stomp', 5.2 * BEAT_MS, {
        front,
        back,
        scenario: [
          { at: dark, event: 'keyframe-next' },
          { at: red, event: 'keyframe-next' },
        ],
      })
      const order = timeline.lightOrder.front
      const samples = everySample(timeline)
      const at = (t: number) => samples.find((sample) => sample.timeMs >= t)!
      const wentDark = order.map(
        (id) =>
          timeline.samples.find((sample) => sample.timeMs > dark && level(sample.lights[id]) < 12)
            ?.timeMs,
      ) as number[]
      const relit = order.map(
        (id) =>
          timeline.samples.find(
            (sample) => sample.timeMs > red && colourClass(sample.lights[id]) === 'r',
          )?.timeMs,
      ) as number[]

      // Lit from the start, dark by the next keyframe's beat, red by the one after.
      expect(order.every((id) => colourClass(at(dark - 50).lights[id]) === 'rg')).toBe(true)
      expect(order.every((id) => level(at(red - 50).lights[id]) < 12)).toBe(true)
      expect(order.every((id) => colourClass(at(red + 1.3 * BEAT_MS).lights[id]) === 'r')).toBe(
        true,
      )
      // Both wipes run left to right, a step apart.
      expect(wentDark.every((t, i) => i === 0 || t - wentDark[i - 1] >= 75)).toBe(true)
      expect(relit.every((t, i) => i === 0 || t - relit[i - 1] >= 75)).toBe(true)
    })
  })

  describe('Stomp phase against the Stage Kit', () => {
    /** Whether every light is dark, every light is lit, or the rig is between the two. */
    function state(sample: SimTimeline['samples'][number], ids: string[]): string {
      const levels = ids.map((id) => level(sample.lights[id]))
      if (levels.every((l) => l < 12)) return 'dark'
      if (levels.every((l) => l >= 30)) return 'lit'
      return 'mixed'
    }

    /** The state each beat ends in, read just before the next beat's keyframe. */
    function beatStates(timeline: SimTimeline, start: number, beats: number, beatMs: number) {
      const samples = everySample(timeline)
      const ids = lightIds(timeline)
      return Array.from({ length: beats }, (_, n) => {
        const t = start + (n + 1) * beatMs
        return state([...samples].reverse().find((sample) => sample.timeMs <= t)!, ids)
      })
    }

    // A keyframe arrives with the cue and on each beat after it, as YARG sends Stomp. Six beats
    // span a measure that lands in a lit state.
    const BEATS = 6
    const opening = (start: number, beatMs: number): ScenarioEntry[] => [
      { at: start, event: 'keyframe-next' },
      ...Array.from({ length: BEATS }, (_, n) => ({
        at: Math.round(start + (n + 1) * beatMs + 10),
        event: 'keyframe-next',
      })),
    ]
    const starts: [string, number, (beatMs: number) => ScenarioEntry[]][] = [
      ['at the start', 0, (beatMs) => opening(0, beatMs)],
      [
        'after another cue, on a measure',
        4,
        (beatMs) => [
          { at: 0, cue: 'Intro' },
          { at: 4 * beatMs, cue: 'Stomp' },
          ...opening(4 * beatMs, beatMs),
        ],
      ],
    ]

    describe.each([
      [4, 4],
      [4, 0],
    ])('on %i+%i', (front, back) => {
      it.each(
        starts.flatMap(([name, beat, scenario]) =>
          [BPM, HALF_BPM].map((bpm): [string, number, number, typeof scenario] => [
            name,
            bpm,
            beat,
            scenario,
          ]),
        ),
      )(
        'opens dark on a first-frame keyframe %s at %i BPM and lights on the next',
        async (_name, bpm, beat, scenario) => {
          const beatMs = 60000 / bpm
          const options = { front, back, bpm, scenario: scenario(beatMs) }
          const ms = (beat + BEATS + 0.5) * beatMs
          const sweeps = await run('Stomp', ms, options)
          const stageKit = await run('Stomp', ms, { ...options, library: 'yarg-stagekit' })
          const expected = beatStates(stageKit, beat * beatMs, BEATS, beatMs)
          expect(expected).toEqual(['dark', 'lit', 'dark', 'lit', 'dark', 'lit'])
          expect(beatStates(sweeps, beat * beatMs, BEATS, beatMs)).toEqual(expected)
        },
      )
    })
  })

  it('lets Silhouettes Spotlight pick up a lit Stomp from the shared stompState', async () => {
    const whiteAfter = async (stompKeyframes: number): Promise<number> => {
      const timeline = await run('Stomp', 2500, {
        scenario: [...keyframes(stompKeyframes, 300), { at: 1500, cue: 'Silhouettes_Spotlight' }],
      })
      const ids = lightIds(timeline)
      return timeline.samples
        .filter((sample) => sample.timeMs > 1700)
        .filter((sample) =>
          ids.some((id) => {
            const [r, g, b] = shown(sample.lights[id])
            return Math.min(r, g, b) >= 90
          }),
        ).length
    }
    expect(await whiteAfter(2)).toBeGreaterThan(0)
    expect(await whiteAfter(1)).toBe(0)
  })

  describe('half time from 110 BPM', () => {
    const B = HALF_BEAT_MS
    const half = (cue: string, ms: number, options: RunOptions = {}): Promise<SimTimeline> =>
      run(cue, ms, { bpm: HALF_BPM, ...options })

    /** Times at which `id` turns bright, from dark or from another colour. */
    function onsets(timeline: SimTimeline, id: string): number[] {
      const samples = everySample(timeline)
      const bright = (light: SimLightSample | null | undefined): boolean => level(light) >= 130
      return samples
        .filter((sample, i) => {
          if (i === 0 || !bright(sample.lights[id])) return false
          const before = samples[i - 1].lights[id]
          return !bright(before) || colourClass(before) !== colourClass(sample.lights[id])
        })
        .map((sample) => sample.timeMs)
    }

    /** Whether one of `ids` turns bright within 150 ms of beat `n` (counting from 0). */
    const startsOn = (timeline: SimTimeline, ids: string[], n: number): boolean =>
      ids.some((id) => onsets(timeline, id).some((t) => t >= n * B && t < n * B + 150))

    /**
     * The light each beat comet starts from on 4+4. Sweep turns at the measure where the last
     * comet lands, so it runs in the Small venue, where the turn also changes the colour.
     */
    const START: Record<string, (timeline: SimTimeline) => string[]> = {
      Warm_Automatic: (t) => [t.lightOrder.front[0]],
      Cool_Automatic: (t) => [t.lightOrder.front[0]],
      Searchlights: (t) => [t.lightOrder.front[0]],
      Sweep: (t) => [t.lightOrder.front[0], t.lightOrder.front.at(-1)!],
      Dischord: (t) => [t.lightOrder.back[0]],
    }
    const BARS = [4, 5, 6, 7, 8, 9, 10, 11]

    it.each(Object.keys(START))(
      '%s starts a comet on beats 1 and 3 of the bar and none on 2 and 4',
      async (cue) => {
        const venue = cue === 'Sweep' ? 'Small' : 'Large'
        const timeline = await half(cue, 13 * B, { venue })
        const starts = BARS.map((n) => [n, startsOn(timeline, START[cue](timeline), n)])
        expect(starts).toEqual(BARS.map((n) => [n, n % 2 === 0]))
      },
    )

    it.each([
      ['Warm_Automatic', 'r'],
      ['Cool_Automatic', 'b'],
      ['Searchlights', 'rg'],
      ['Sweep', 'r'],
    ])('%s beat comet crosses over at least 1.2 beats', async (cue, cls) => {
      const timeline = await half(cue, 6 * B)
      const times = firstLit(timeline, timeline.lightOrder.front, cls, 2 * B, 5 * B)
      expect(travels(times, 1.2 * B)).toBe(true)
    })

    it('starts a new Big Rock Ending comet on every beat and none on the half beat', async () => {
      const timeline = await half('BigRockEnding', 13 * B)
      const first = [timeline.lightOrder.front[0]]
      expect(BARS.map((n) => startsOn(timeline, first, n))).toEqual(BARS.map(() => true))
      expect(BARS.map((n) => startsOn(timeline, first, n + 0.5))).toEqual(BARS.map(() => false))
    })

    it('launches the Frenzy front on beats 1 and 3 and the back on beats 2 and 4', async () => {
      const timeline = await half('Frenzy', 13 * B)
      const lead = [timeline.lightOrder.front[0]]
      const answer = [timeline.lightOrder.back.at(-1)!]
      expect(BARS.map((n) => startsOn(timeline, lead, n))).toEqual(BARS.map((n) => n % 2 === 0))
      expect(BARS.map((n) => startsOn(timeline, answer, n))).toEqual(BARS.map((n) => n % 2 === 1))
    })

    it.each(['Intro', 'Flare_Slow'])(
      '%s measure comet still crosses in about two beats',
      async (cue) => {
        const timeline = await half(cue, 8 * B, { front: 4, back: 0 })
        const cls = cue === 'Intro' ? 'g' : 'rgb'
        const times = firstLit(timeline, timeline.lightOrder.front, cls, 4 * B, 8 * B)
        expect(travels(times, 1.2 * B)).toBe(true)
        expect(times.at(-1)! - times[0]!).toBeLessThan(2 * B)
      },
    )

    it('wipes Cool Manual across within one beat of its keyframe', async () => {
      const at = 2 * B + 10
      const timeline = await half('Cool_Manual', 4 * B, {
        front: 4,
        back: 0,
        scenario: keyframes(1, at, B),
      })
      const times = firstLit(timeline, timeline.lightOrder.front, 'g', at, at + B)
      expect(travels(times, 0.6 * B)).toBe(true)
    })

    it.each(BEAT_CUES)('%s fires on the beat the cue starts with', async (cue) => {
      const timeline = await half(cue, 2000)
      const ids = lightIds(timeline)
      expect(
        timeline.samples.some(
          (sample) => sample.timeMs <= 150 && ids.some((id) => level(sample.lights[id]) >= 100),
        ),
      ).toBe(true)
    })

    describe.each([
      [4, 4],
      [4, 0],
    ])('on %i+%i', (front, back) => {
      // A comet over a field changes a light twice as it passes, so the half-time rule is the
      // full-time one over two beats. Sweep's turn at the measure dims the light where the
      // landing comet and the next one meet, one change more.
      it.each([...BEAT_CUES, ...MEASURE_CUES])(
        '%s changes no light colour more than twice in two beats',
        async (cue) => {
          const timeline = await half(cue, 13 * B, { front, back })
          expect(mostClassChangesPerBeat(timeline, 2 * B)).toBeLessThanOrEqual(
            cue === 'Sweep' ? 3 : 2,
          )
        },
      )

      it.each(BEAT_CUES)('%s changes at least once in every 2.4 beats', async (cue) => {
        const changes = changeTimes(await half(cue, 13 * B, { front, back }))
        for (let start = B; start + 2.4 * B <= 13 * B; start += 100) {
          expect([start, changes.some((t) => t > start && t <= start + 2.4 * B)]).toEqual([
            start,
            true,
          ])
        }
      })
    })
  })
})
