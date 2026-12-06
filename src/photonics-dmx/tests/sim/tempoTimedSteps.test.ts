import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals'
import { CueSimulator } from '../../sim/CueSimulator'
import type { SimLightSample, SimTimeline } from '../../sim/types'
import { DEFAULT_BEAT_MS } from '../../helpers/tempo'
import { alt1DataDir } from '../helpers/retiredLibraries'

// Each case loads a cue library and runs two seconds of virtual frames.
jest.setTimeout(60000)

const FRAME_RATE_HZ = 200
const FRAME_MS = 1000 / FRAME_RATE_HZ

const beatMsAt = (bpm: number): number => (bpm > 0 ? 60000 / bpm : DEFAULT_BEAT_MS)

/** The spans `lit` holds true on light `id`, each start to end in ms, leaving out unfinished ones. */
function litSpans(
  timeline: SimTimeline,
  id: string,
  lit: (light: SimLightSample | null) => boolean,
): number[] {
  const spans: number[] = []
  let since: number | null = null
  for (const sample of timeline.samples) {
    const on = lit(sample.lights[id] ?? null)
    if (on && since === null) since = sample.timeMs
    else if (!on && since !== null) {
      spans.push(sample.timeMs - since)
      since = null
    }
  }
  return spans
}

const white = (light: SimLightSample | null): boolean =>
  !!light && light.red * (light.intensity / 255) * light.opacity > 127

const yellow = (light: SimLightSample | null): boolean =>
  !!light && light.intensity > 0 && light.red > 0 && light.green > 0 && light.blue === 0

/** Each yarg-alt1 strobe and N, where it stays dark for a beat / N between flashes. */
const STROBE_BEAT_DIVISOR: Array<[string, number]> = [
  ['Strobe_Slow', 4],
  ['Strobe_Medium', 8],
  ['Strobe_Fast', 16],
  ['Strobe_Fastest', 32],
]

describe('the yarg-alt1 strobes', () => {
  let alt1: ReturnType<typeof alt1DataDir>
  beforeAll(() => {
    alt1 = alt1DataDir()
  })
  afterAll(() => alt1.dispose())

  /** The dark gaps between the flashes of `cue` at `bpm`. */
  async function darkGaps(cue: string, bpm: number): Promise<number[]> {
    const sim = await CueSimulator.create({
      library: 'yarg-alt1',
      baseDir: alt1.baseDir,
      frontCount: 1,
      backCount: 0,
      strobeCount: 1,
      bpm,
      frameRateHz: FRAME_RATE_HZ,
      frameStepMs: 1,
      sampling: 'publish',
    })
    try {
      sim.setCue(cue)
      const timeline = await sim.run(2000)
      const id = timeline.lightOrder.strobe[0]!
      return litSpans(timeline, id, (light) => !white(light))
        .slice(1)
        .filter((gap) => gap > 0)
    } finally {
      sim.dispose()
    }
  }

  it.each(
    STROBE_BEAT_DIVISOR.flatMap(([cue, divisor]) =>
      [0, 40, 150, 300].map((bpm): [string, number, number] => [cue, divisor, bpm]),
    ),
  )('%s stays dark for a beat / %d between flashes at %d BPM', async (cue, divisor, bpm) => {
    const darkMs = beatMsAt(bpm) / divisor

    const gaps = await darkGaps(cue, bpm)

    expect(gaps.length).toBeGreaterThan(2)
    for (const gap of gaps) {
      expect(gap).toBeGreaterThanOrEqual(darkMs - 1)
      expect(gap).toBeLessThanOrEqual(darkMs + FRAME_MS + 1)
    }
  })
})

describe('the yarg-stagekit Searchlights', () => {
  const TEMPO_CHANGE_MS = 2000

  /** Each yellow span on the front row as [start, length] in ms, with 120 BPM dropping to 60. */
  async function yellowSpansAcrossTempoChange(): Promise<Array<[number, number]>> {
    const sim = await CueSimulator.create({
      library: 'yarg-stagekit',
      frontCount: 8,
      backCount: 0,
      bpm: 120,
      sampling: 'publish',
    })
    try {
      sim.setCue('Searchlights')
      sim.schedule({ at: TEMPO_CHANGE_MS, bpm: 60 })
      const timeline = await sim.run(6000)
      return timeline.lightOrder.front.flatMap((id) => {
        const spans: Array<[number, number]> = []
        let since: number | null = null
        for (const sample of timeline.samples) {
          const on = yellow(sample.lights[id] ?? null)
          if (on && since === null) since = sample.timeMs
          else if (!on && since !== null) {
            spans.push([since, sample.timeMs - since])
            since = null
          }
        }
        return spans
      })
    } finally {
      sim.dispose()
    }
  }

  it('steps a quarter beat at the tempo of each lap it starts', async () => {
    const spans = await yellowSpansAcrossTempoChange()
    // The lap running when the tempo drops finishes at the old step, so the new step shows from
    // the first lap started a full old lap after the change.
    const before = spans.filter(([start]) => start < TEMPO_CHANGE_MS).map(([, ms]) => ms)
    const after = spans.filter(([start]) => start >= TEMPO_CHANGE_MS + 1200).map(([, ms]) => ms)

    expect(before.length).toBeGreaterThan(7)
    expect(after.length).toBeGreaterThan(7)
    for (const ms of before) expect(Math.abs(ms - beatMsAt(120) / 4)).toBeLessThanOrEqual(10)
    for (const ms of after) expect(Math.abs(ms - beatMsAt(60) / 4)).toBeLessThanOrEqual(10)
  })
})

describe('the audio-stagekit Searchlights', () => {
  /** How long each light holds yellow, with a beat every `beatMs` and `bpm` reported. */
  async function yellowSpans(bpm: number, beatMs: number): Promise<number[]> {
    const sim = await CueSimulator.create({
      library: 'audio-stagekit',
      domain: 'audio',
      frontCount: 4,
      backCount: 4,
      bpm,
      sampling: 'publish',
    })
    try {
      sim.setCue('audio-sk-searchlights')
      if (bpm === 0) {
        for (let at = 0; at < 2000; at += beatMs) sim.schedule({ at, event: 'beat' })
      }
      const timeline = await sim.run(2000)
      const ids = [...timeline.lightOrder.front, ...timeline.lightOrder.back]
      return ids.flatMap((id) => litSpans(timeline, id, yellow).filter((span) => span > 20))
    } finally {
      sim.dispose()
    }
  }

  it.each([0, 100, 150])('steps each light on for half a beat at %d BPM', async (bpm) => {
    const stepMs = beatMsAt(bpm) / 2

    const spans = await yellowSpans(bpm, beatMsAt(bpm))

    expect(spans.length).toBeGreaterThan(3)
    for (const span of spans) {
      expect(span).toBeGreaterThanOrEqual(stepMs - 10)
      expect(span).toBeLessThanOrEqual(stepMs + 10)
    }
  })
})
