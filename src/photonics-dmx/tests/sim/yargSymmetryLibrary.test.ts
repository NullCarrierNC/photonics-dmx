import * as fs from 'fs'
import * as path from 'path'
import { describe, expect, it, jest } from '@jest/globals'
import { CueSimulator } from '../../sim/CueSimulator'
import type { ScenarioEntry, SimLightSample, SimTimeline, VenueSize } from '../../sim/types'

jest.setTimeout(60000)

const LIBRARY = 'yarg-symmetry'
const LIBRARY_FILE = path.resolve(
  __dirname,
  '../../../../resources/defaults/node-data/cues/yarg/yarg-symmetry.json',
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

const CLOCK_CUES = ['Menu', 'Score', 'Fallback']
const MANUAL_CUES = ['Warm_Manual', 'Cool_Manual']
const KEYFRAME_CUES = [...MANUAL_CUES, 'Default', 'Stomp', 'Dischord']
const HALF_BEAT_CUES = ['BigRockEnding', 'Frenzy']
/** Cues whose look pops on every beat. */
const POP_CUES = CUE_TYPES.filter((cue) => ![...CLOCK_CUES, ...MANUAL_CUES].includes(cue))

const keyframes = (count: number): ScenarioEntry[] =>
  Array.from({ length: count }, (_, i) => ({ at: 500 * (i + 1), event: 'keyframe-next' }))
const redDrums: ScenarioEntry[] = [700, 1900, 3100].map((at) => ({ at, event: 'drum-red' }))

/** A band at 120 BPM: kicks on 1 and 3, snares on 2 and 4, cymbals, a vocal that toggles every
 * 250 ms for two beats then holds, and keyframes off the beat. */
const BAND: ScenarioEntry[] = [
  ...Array.from({ length: 11 }, (_, i) => ({
    at: 500 * (i + 1),
    event: i % 2 === 0 ? 'drum-kick' : 'drum-red',
  })),
  ...[1250, 1500, 1750, 2000].map((at, i) => ({
    at,
    event: i % 2 === 0 ? 'vocal-note' : 'vocal-note-off',
  })),
  { at: 2250, event: 'vocal-note' },
  { at: 3600, event: 'vocal-note-off' },
  { at: 3380, event: 'drum-blue-cymbal' },
  { at: 5380, event: 'drum-green-cymbal' },
  ...Array.from({ length: 11 }, (_, i) => ({ at: 750 + 500 * i, event: 'keyframe-next' })),
]

/** What each cue runs with to light up: keyframes, red drums, a cue before it. */
const SCENARIOS: Record<string, ScenarioEntry[]> = {
  Default: [...keyframes(7), ...redDrums],
  Stomp: keyframes(7),
  Warm_Manual: keyframes(7),
  Cool_Manual: keyframes(7),
  Dischord: [...keyframes(7), ...redDrums],
  Silhouettes_Spotlight: [
    { at: 0, cue: 'Intro' },
    { at: 400, cue: 'Silhouettes_Spotlight' },
    ...redDrums,
  ],
}

interface Run {
  cue: string
  library?: string
  front?: number
  back?: number
  venue?: VenueSize
  scenario?: ScenarioEntry[]
  ms?: number
}

async function play({
  cue,
  library = LIBRARY,
  front = 4,
  back = 4,
  venue = 'Large',
  scenario,
  ms = 4000,
}: Run) {
  const sim = await CueSimulator.create({
    library,
    frontCount: front,
    backCount: back,
    bpm: 120,
    venue,
    sampleIntervalMs: 10,
  })
  try {
    sim.setCue(cue)
    sim.loadScenario(scenario ?? SCENARIOS[cue] ?? [])
    return await sim.run(ms)
  } finally {
    sim.dispose()
  }
}

/** The colour a light shows, as red, green and blue scaled by its intensity. */
function rgb(light: SimLightSample | null | undefined): number[] {
  if (!light) return [0, 0, 0]
  const scale = (light.intensity / 255) * light.opacity
  return [light.red, light.green, light.blue].map((c) => Math.round(c * scale))
}

const shown = (light: SimLightSample | null | undefined): string => rgb(light).join(',')
const level = (light: SimLightSample | null | undefined): number => Math.max(...rgb(light))

/** The hue a light shows: its strong channels, or dark. */
function colourClass(light: SimLightSample | null | undefined): string {
  const [r, g, b] = rgb(light)
  const top = Math.max(r, g, b)
  if (top < 12) return 'dark'
  return [r, g, b].map((c, i) => (c > 0.35 * top ? 'RGB'[i] : '')).join('')
}

const isLit = (light: SimLightSample | null | undefined): boolean => level(light) > 20

const allLights = (timeline: SimTimeline): string[] => [
  ...timeline.lightOrder.front,
  ...timeline.lightOrder.back,
]

const sampleAt = (timeline: SimTimeline, timeMs: number) =>
  timeline.samples.filter((s) => s.timeMs <= timeMs).at(-1)

const litAt = (timeline: SimTimeline, timeMs: number): string[] => {
  const sample = sampleAt(timeline, timeMs)
  return allLights(timeline).filter((id) => isLit(sample?.lights[id]))
}

const levelAt = (timeline: SimTimeline, id: string, timeMs: number): number =>
  level(sampleAt(timeline, timeMs)?.lights[id])

/** Every sample where a light and its mirror in the same row show different colours. */
function mirrorBreaks(timeline: SimTimeline): string[] {
  const rows = [timeline.lightOrder.front, timeline.lightOrder.back]
  return timeline.samples.flatMap((sample) =>
    rows.flatMap((row) =>
      row.slice(0, Math.floor(row.length / 2)).flatMap((id, i) => {
        const mirror = row[row.length - 1 - i]
        const [a, b] = [shown(sample.lights[id]), shown(sample.lights[mirror])]
        return a === b ? [] : [`${sample.timeMs} ms ${id} ${a} against ${mirror} ${b}`]
      }),
    ),
  )
}

/** Times a light settles on a new colour class, ignoring classes held under 100 ms (the
 * middle of a dissolve). */
function classChanges(timeline: SimTimeline, id: string, fromMs: number): number[] {
  const runs: { cls: string; at: number }[] = []
  for (const sample of timeline.samples) {
    const cls = colourClass(sample.lights[id])
    if (runs.at(-1)?.cls !== cls) runs.push({ cls, at: sample.timeMs })
  }
  const end = timeline.samples.at(-1)?.timeMs ?? 0
  const settled = runs.filter((run, i) => (runs[i + 1]?.at ?? end) - run.at >= 100)
  const merged = settled.filter((run, i) => i === 0 || settled[i - 1].cls !== run.cls)
  return merged
    .slice(1)
    .map((run) => run.at)
    .filter((at) => at >= fromMs)
}

/** The rig's state at a sample, coarse enough to ignore rounding. */
const rigState = (timeline: SimTimeline, sample: SimTimeline['samples'][number]): string =>
  allLights(timeline)
    .map((id) => `${colourClass(sample.lights[id])}${Math.round(level(sample.lights[id]) / 15)}`)
    .join(' ')

/** The 4-light row's mirrored pairs, front row only. */
const INNER = ['front-2', 'front-3']
const OUTER = ['front-1', 'front-4']
const EVERY = [...OUTER, ...INNER]

type Accent = [event: string, selection: string[]]
const KICK: Accent = ['drum-kick', EVERY]
const SNARE_INNER: Accent = ['drum-red', INNER]
const CYMBAL_OUTER: Accent = ['drum-blue-cymbal', OUTER]
const VOCAL_INNER: Accent = ['vocal-note', INNER]
const BAND_KIT = [KICK, SNARE_INNER, CYMBAL_OUTER, VOCAL_INNER]

/** The drum and vocal accents each cue answers, and the pair each one strikes on a 4-light row. */
const ACCENTS: Record<string, Accent[]> = {
  Intro: [KICK, CYMBAL_OUTER],
  Silhouettes: [KICK],
  Flare_Slow: [KICK],
  Flare_Fast: [KICK],
  Warm_Automatic: BAND_KIT,
  Warm_Manual: [SNARE_INNER, VOCAL_INNER],
  Cool_Automatic: BAND_KIT,
  Cool_Manual: [SNARE_INNER, VOCAL_INNER],
  Harmony: BAND_KIT,
  Searchlights: [KICK, CYMBAL_OUTER],
  Sweep: [KICK],
  BigRockEnding: [KICK, SNARE_INNER, CYMBAL_OUTER],
  Default: [KICK, ['drum-red', OUTER]],
  Stomp: [KICK],
  Dischord: [KICK, ['drum-red', EVERY]],
  Frenzy: [KICK],
  Silhouettes_Spotlight: [KICK, VOCAL_INNER],
  Verse: BAND_KIT,
  Chorus: BAND_KIT,
}

describe('yarg-symmetry library', () => {
  const file: { cues: { cueType: string; nodes: { events: { eventType: string }[] } }[] } =
    JSON.parse(fs.readFileSync(LIBRARY_FILE, 'utf8'))

  it('ships every Stage Kit cue type except the strobes and star power, plus Verse and Chorus', () => {
    expect(file.cues.map((c) => c.cueType).sort()).toEqual([...CUE_TYPES].sort())
  })

  it('answers no guitar, bass or keys notes', () => {
    const instrumentEvents = file.cues.flatMap((c) =>
      c.nodes.events
        .map((e) => e.eventType)
        .filter((type) => /^(guitar|bass|keys)-/.test(type))
        .map((type) => `${c.cueType} ${type}`),
    )
    expect(instrumentEvents).toEqual([])
  })

  it.each(CUE_TYPES)('%s lights the rig within two seconds on 4+4', async (cue) => {
    const switches = (SCENARIOS[cue] ?? []).filter((step) => step.cue === cue)
    const from = Math.max(0, ...switches.map((step) => step.at))
    const timeline = await play({ cue, ms: from + 2000 })
    const lit = timeline.samples
      .filter((s) => s.timeMs > from)
      .some((s) => allLights(timeline).some((id) => isLit(s.lights[id])))
    expect(lit).toBe(true)
  })
})

describe('yarg-symmetry pace', () => {
  it.each(POP_CUES)('%s changes visibly every 600 ms on 4+0 with beats only', async (cue) => {
    const timeline = await play({ cue, front: 4, back: 0, scenario: [], ms: 5000 })
    const still: number[] = []
    for (let from = 1000; from + 600 <= 5000; from += 100) {
      const states = new Set(
        timeline.samples
          .filter((s) => s.timeMs >= from && s.timeMs < from + 600)
          .map((s) => rigState(timeline, s)),
      )
      if (states.size < 2) still.push(from)
    }
    expect(still).toEqual([])
  })

  it.each(MANUAL_CUES)('%s holds still between keyframes and swaps on each one', async (cue) => {
    const timeline = await play({ cue, front: 4, back: 0, scenario: [], ms: 3000 })
    const states = new Set(
      timeline.samples.filter((s) => s.timeMs >= 500).map((s) => rigState(timeline, s)),
    )
    expect(states.size).toBe(1)
    const swapped = await play({
      cue,
      front: 4,
      back: 0,
      scenario: [{ at: 1000, event: 'keyframe-next' }],
      ms: 1500,
    })
    expect(colourClass(sampleAt(swapped, 1400)?.lights['front-2'])).toBe(
      colourClass(sampleAt(swapped, 900)?.lights['front-1']),
    )
    expect(colourClass(sampleAt(swapped, 1400)?.lights['front-1'])).toBe(
      colourClass(sampleAt(swapped, 900)?.lights['front-2']),
    )
  })

  it.each(CUE_TYPES.filter((cue) => cue !== 'Silhouettes_Spotlight'))(
    '%s changes no light colour more than twice per beat (four in the half-beat cues)',
    async (cue) => {
      const limit = HALF_BEAT_CUES.includes(cue) ? 4 : 2
      const scenario = KEYFRAME_CUES.includes(cue)
        ? Array.from({ length: 5 }, (_, i) => ({ at: 1000 * (i + 1), event: 'keyframe-next' }))
        : []
      for (const [front, back] of [
        [4, 0],
        [4, 4],
      ]) {
        const timeline = await play({ cue, front, back, scenario, ms: 6000 })
        const busiest = allLights(timeline).map((id) => {
          const changes = classChanges(timeline, id, 500)
          const most = Math.max(
            0,
            ...changes.map((at) => changes.filter((t) => t >= at && t < at + 500).length),
          )
          return { id, most }
        })
        const over = busiest.filter(({ most }) => most > limit)
        expect({ rig: `${front}+${back}`, over }).toEqual({ rig: `${front}+${back}`, over: [] })
      }
    },
  )

  it('swings the Searchlights beam out and back every two beats on a 4-light row', async () => {
    const timeline = await play({ cue: 'Searchlights', front: 4, back: 0, scenario: [], ms: 4500 })
    const edgeBrighter = [1400, 1900, 2400, 2900, 3400, 3900].map(
      (ms) => levelAt(timeline, 'front-1', ms) > levelAt(timeline, 'front-2', ms),
    )
    expect(edgeBrighter).toEqual([false, true, false, true, false, true])
  })

  it('takes a beat for each Searchlights comet to cross half of an 8-light row', async () => {
    const timeline = await play({ cue: 'Searchlights', front: 8, back: 0, scenario: [], ms: 3000 })
    /** When the yellow comet first lights a light near its full level after `from`. */
    const reaches = (id: string, from: number) =>
      timeline.samples.find(
        (s) => s.timeMs >= from && colourClass(s.lights[id]) === 'RG' && level(s.lights[id]) >= 115,
      )?.timeMs ?? 0
    // The beat at 1000 sends the yellow comet out from the centre, the beat at 1500 back.
    expect(reaches('front-1', 1000) - reaches('front-4', 1000)).toBeGreaterThanOrEqual(400)
    expect(reaches('front-4', 1550) - reaches('front-1', 1500)).toBeGreaterThanOrEqual(400)
  })
})

describe('yarg-symmetry pop', () => {
  // A lit light that holds still between beats: the flares once they have glided out, a
  // toggle cue between keyframes, the green and song wings between bars.
  it.each(['Flare_Slow', 'Flare_Fast', 'Default', 'Intro', 'Verse', 'Stomp'])(
    '%s pops to full on the beat and settles back within 150 ms, steady until the next beat',
    async (cue) => {
      const timeline = await play({ cue, front: 4, back: 0, scenario: [], ms: 3600 })
      const id = 'front-1'
      // The bar at 2000 flaps the wings, so the beats checked are the ones inside the bars.
      for (const beat of [1500, 2500, 3000]) {
        const peak = Math.max(...[20, 30, 40, 50, 60].map((ms) => levelAt(timeline, id, beat + ms)))
        const rest = levelAt(timeline, id, beat - 10)
        const settled = [160, 250, 350, 450, 490].map((ms) => levelAt(timeline, id, beat + ms))
        expect({ cue, beat, popped: peak >= 1.25 * rest }).toEqual({ cue, beat, popped: true })
        expect({ cue, beat, settled }).toEqual({ cue, beat, settled: settled.map(() => rest) })
      }
    },
  )

  it.each(MANUAL_CUES)('%s does not pulse on the beat or the kick', async (cue) => {
    const timeline = await play({
      cue,
      front: 4,
      back: 0,
      scenario: [1300, 1800].map((at) => ({ at, event: 'drum-kick' })),
      ms: 2500,
    })
    const levels = new Set(
      timeline.samples.filter((s) => s.timeMs >= 500).map((s) => level(s.lights['front-1'])),
    )
    expect(levels.size).toBe(1)
  })

  it('keeps every lit light its own hue and every dark light dark through the pop', async () => {
    const timeline = await play({ cue: 'Default', front: 4, back: 0, scenario: [], ms: 1600 })
    const [rest, peak] = [sampleAt(timeline, 1490), sampleAt(timeline, 1540)]
    expect(EVERY.map((id) => colourClass(peak?.lights[id]))).toEqual(
      EVERY.map((id) => colourClass(rest?.lights[id])),
    )
    expect(INNER.map((id) => level(peak?.lights[id]))).toEqual([0, 0])
  })
})

describe('yarg-symmetry band accents', () => {
  const cases = Object.entries(ACCENTS).flatMap(([cue, accents]) =>
    accents.map(([event, selection]) => [cue, event, selection] as const),
  )

  it.each(cases)('%s answers %s on its pair within 120 ms', async (cue, event, selection) => {
    const at = 1300
    // Two keyframes toggle the keyframe cues away and back to their lit first state.
    const base = KEYFRAME_CUES.includes(cue)
      ? [600, 900].map((ms) => ({ at: ms, event: 'keyframe-next' }))
      : []
    const quiet = await play({ cue, front: 4, back: 0, scenario: base, ms: 1500 })
    const struck = await play({
      cue,
      front: 4,
      back: 0,
      scenario: [...base, { at, event }],
      ms: 1500,
    })
    const times = struck.samples.map((s) => s.timeMs).filter((t) => t > at && t <= at + 120)
    // The kick lifts what is lit, in its own hue, so a dark light has nothing to lift.
    const kick = event === 'drum-kick'
    const answering = kick ? selection.filter((id) => levelAt(quiet, id, at + 60) >= 25) : selection
    expect(answering.length).toBeGreaterThan(0)
    const unchanged = answering.filter(
      (id) =>
        !times.some((t) => {
          const [before, after] = [sampleAt(quiet, t)?.lights[id], sampleAt(struck, t)?.lights[id]]
          if (kick) return level(after) >= 1.15 * level(before)
          const [a, b] = [rgb(before), rgb(after)]
          return Math.max(...a.map((c, i) => Math.abs(c - b[i]))) >= 20
        }),
    )
    expect(unchanged).toEqual([])
  })

  it.each(['Warm_Automatic', 'Verse', 'Chorus', 'Silhouettes_Spotlight'])(
    '%s holds the singer on the inner pair through gaps between notes',
    async (cue) => {
      // Notes of 100 ms with 150 ms gaps for two seconds, then silence.
      const notes = Array.from({ length: 8 }, (_, i) => [
        { at: 1000 + 250 * i, event: 'vocal-note' },
        { at: 1100 + 250 * i, event: 'vocal-note-off' },
      ]).flat()
      const timeline = await play({ cue, front: 4, back: 0, scenario: [], ms: 4000 })
      const singing = await play({ cue, front: 4, back: 0, scenario: notes, ms: 4000 })
      const held = singing.samples
        .filter((s) => s.timeMs >= 1060 && s.timeMs <= 2850)
        .map((s) => shown(s.lights['front-2']))
      expect(new Set(held).size).toBe(1)
      expect(held[0]).not.toBe(shown(sampleAt(timeline, 1500)?.lights['front-2']))
      // Released a beat after the last note ends at 2850, over 200 ms.
      expect(shown(sampleAt(singing, 3300)?.lights['front-2'])).toBe(held[0])
      expect(shown(sampleAt(singing, 3700)?.lights['front-2'])).toBe(
        shown(sampleAt(timeline, 3700)?.lights['front-2']),
      )
    },
  )
})

/** A bar of the band at 120 BPM: kicks on 1 and 3, snares on 2 and 4, a vocal note after it. */
const SNARE_AT = 1500
const VOCAL_AT = 2600
const BAND_BAR: ScenarioEntry[] = [
  ...[1000, 2000].map((at) => ({ at, event: 'drum-kick' })),
  ...[SNARE_AT, 2500].map((at) => ({ at, event: 'drum-red' })),
  { at: VOCAL_AT, event: 'vocal-note' },
  { at: 3200, event: 'vocal-note-off' },
]

describe('yarg-symmetry Automatic centre', () => {
  it.each([
    ['Cool_Automatic', 'B', 'G'],
    ['Warm_Automatic', 'R', 'RG'],
  ])(
    '%s turns the centre the step colour on the snare and the stage colour on the vocal',
    async (cue, stepHue, stageHue) => {
      for (const back of [4, 0]) {
        const timeline = await play({ cue, front: 4, back, scenario: BAND_BAR, ms: 2800 })
        const centre = (ms: number) =>
          INNER.map((id) => colourClass(sampleAt(timeline, ms)?.lights[id]))
        expect({ back, snare: centre(SNARE_AT + 60), vocal: centre(VOCAL_AT + 60) }).toEqual({
          back,
          snare: [stepHue, stepHue],
          vocal: [stageHue, stageHue],
        })
      }
    },
  )
})

describe('yarg-symmetry Stomp phase', () => {
  /** A keyframe on the cue's first frame, then one on every beat. */
  const FIRST_FRAME_KEYFRAMES: ScenarioEntry[] = [0, 500, 1000, 1500, 2000, 2500].map((at) => ({
    at,
    event: 'keyframe-next',
  }))

  const phase = async (library: string, front: number, back: number): Promise<string[]> => {
    const timeline = await play({
      cue: 'Stomp',
      library,
      front,
      back,
      scenario: FIRST_FRAME_KEYFRAMES,
      ms: 3000,
    })
    return [250, 750, 1250, 1750, 2250, 2750].map((ms) =>
      litAt(timeline, ms).length > 0 ? 'lit' : 'dark',
    )
  }

  it.each([
    [4, 4],
    [4, 0],
  ])(
    'takes a keyframe on the first frame as a toggle on %i+%i, beat for beat with the Stage Kit',
    async (front, back) => {
      const stageKit = await phase('yarg-stagekit', front, back)
      expect(stageKit).toEqual(['dark', 'lit', 'dark', 'lit', 'dark', 'lit'])
      expect(await phase(LIBRARY, front, back)).toEqual(stageKit)
    },
  )
})

describe('yarg-symmetry mirroring', () => {
  const RIGS: [number, number][] = [
    [4, 4],
    [4, 0],
    [3, 3],
    [8, 8],
  ]

  it.each(CUE_TYPES)(
    '%s shows the same colour on each light and its mirror in the row with the band playing',
    async (cue) => {
      for (const venue of ['Large', 'Small'] as VenueSize[]) {
        for (const [front, back] of RIGS) {
          const scenario = cue === 'Silhouettes_Spotlight' ? SCENARIOS[cue] : BAND
          const timeline = await play({ cue, front, back, venue, scenario, ms: 6000 })
          const rig = `${front}+${back} ${venue}`
          expect({ rig, breaks: mirrorBreaks(timeline).slice(0, 5) }).toEqual({ rig, breaks: [] })
        }
      }
    },
  )
})

describe('yarg-symmetry moves', () => {
  const redAt = (timeline: SimTimeline, ms: number) =>
    litAt(timeline, ms).filter(
      (id) =>
        colourClass(sampleAt(timeline, ms)?.lights[id]) === 'R' && levelAt(timeline, id, ms) > 100,
    )

  it('steps Warm_Automatic out one mirrored pair per beat on an 8-light row', async () => {
    const timeline = await play({
      cue: 'Warm_Automatic',
      front: 8,
      back: 0,
      scenario: [],
      ms: 2500,
    })
    expect([250, 750, 1250, 1750, 2250].map((ms) => redAt(timeline, ms))).toEqual([
      ['front-4', 'front-5'],
      ['front-3', 'front-6'],
      ['front-2', 'front-7'],
      ['front-1', 'front-8'],
      [],
    ])
  })

  it('chases the Sweep pair in from the edges every beat with no rest', async () => {
    const timeline = await play({ cue: 'Sweep', front: 4, back: 0, scenario: [], ms: 2500 })
    expect([250, 750, 1250, 1750, 2250].map((ms) => redAt(timeline, ms))).toEqual([
      OUTER,
      INNER,
      OUTER,
      INNER,
      OUTER,
    ])
  })

  it('toggles the lit Default pair on each keyframe, the other pair dark', async () => {
    const timeline = await play({
      cue: 'Default',
      front: 4,
      back: 0,
      scenario: [{ at: 1000, event: 'keyframe-next' }],
      ms: 1600,
    })
    expect(litAt(timeline, 900)).toEqual(OUTER)
    expect(litAt(timeline, 1400)).toEqual(INNER)
  })

  it('glides the flares out from the centre and holds', async () => {
    const timeline = await play({ cue: 'Flare_Slow', front: 4, back: 0, scenario: [], ms: 2500 })
    expect(levelAt(timeline, 'front-2', 400)).toBeGreaterThan(levelAt(timeline, 'front-1', 400))
    expect(litAt(timeline, 2400)).toEqual(EVERY.sort())
  })

  it('flaps the song wings on the bar, not the beat', async () => {
    const timeline = await play({ cue: 'Chorus', front: 4, back: 0, scenario: [], ms: 4500 })
    const brighter = [1200, 1700, 2300, 2800, 3300, 3800].map(
      (ms) => levelAt(timeline, 'front-1', ms) > levelAt(timeline, 'front-2', ms),
    )
    expect(brighter).toEqual([true, true, false, false, false, false])
  })
})

describe('yarg-symmetry shared Stomp state', () => {
  const afterStomp = async (stompKeyframes: number): Promise<string[]> => {
    const timeline = await play({
      cue: 'Stomp',
      scenario: [...keyframes(stompKeyframes), { at: 1600, cue: 'Silhouettes_Spotlight' }],
      ms: 2400,
    })
    return litAt(timeline, 2300)
  }

  it('gives Silhouettes Spotlight a lit rig after a Stomp that ended lit', async () => {
    expect(await afterStomp(2)).toHaveLength(8)
  })

  it('gives Silhouettes Spotlight a dark rig after a Stomp that ended dark', async () => {
    expect(await afterStomp(1)).toEqual([])
  })
})
