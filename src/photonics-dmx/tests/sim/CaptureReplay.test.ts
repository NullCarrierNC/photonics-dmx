import { afterEach, describe, expect, it } from '@jest/globals'
import { gzipSync } from 'zlib'
import { CueSimulator, type CueSimulatorOptions } from '../../sim/CueSimulator'
import type { SimLightSample, SimSample, SimTimeline } from '../../sim/types'
import { captureHeaderLines } from '../../sim/capture/captureReplay'
import { checkCaptureFlags, readCaptureWindow } from '../../sim/capture/captureSource'
import {
  BeatByte,
  DrumNotesByte,
  GuitarBassKeyboardNotesByte,
  KeyFrameByte,
  PostProcessingByte,
  SceneIndexByte,
  StrobeByte,
  VenueSizeByte,
} from '../../listeners/YARG/yargTypes'
import { buildYargPacket, type YargPacketFieldValues } from '../helpers/yargPacket'

const BLACKOUT_FAST = 8
const DEFAULT = 0

/** A quiet gameplay frame for two players, with `fields` laid over it. */
const frame = (fields: Partial<YargPacketFieldValues> = {}): Buffer =>
  buildYargPacket({
    datagramVersion: 5,
    scene: SceneIndexByte.Gameplay,
    venue: VenueSizeByte.Small,
    bpm: 120,
    guitarNotes: GuitarBassKeyboardNotesByte.None,
    bassNotes: GuitarBassKeyboardNotesByte.None,
    drumNotes: DrumNotesByte.None,
    keysNotes: GuitarBassKeyboardNotesByte.None,
    vocalNote: 0,
    harmony0Note: 0,
    harmony1Note: 0,
    harmony2Note: 0,
    lightingCue: BLACKOUT_FAST,
    postProcessing: PostProcessingByte.Default,
    fogState: false,
    strobe: StrobeByte.Strobe_Off,
    beat: BeatByte.Off,
    keyframe: KeyFrameByte.Off,
    bonusEffect: false,
    playerStarPower: [
      { amount: 0, isActive: false },
      { amount: 0, isActive: false },
    ],
    ...fields,
  })

const STAR_POWER_ONE = [
  { amount: 255, isActive: true },
  { amount: 0, isActive: false },
]

/** How the frame at each time differs from the quiet frame. Times without an entry are quiet. */
const CHANGES: Record<number, Partial<YargPacketFieldValues>> = {
  500: { beat: BeatByte.Measure },
  600: { keyframe: KeyFrameByte.KeyframeNext },
  650: {
    guitarNotes: GuitarBassKeyboardNotesByte.Green | GuitarBassKeyboardNotesByte.Red,
    drumNotes: DrumNotesByte.Kick,
  },
  700: { vocalNote: 64 },
  750: { vocalNote: 64, beat: BeatByte.Strong },
  800: { vocalNote: 64, playerStarPower: STAR_POWER_ONE },
  850: { playerStarPower: STAR_POWER_ONE },
  900: { bpm: 140 },
}

/** The cue the chart calls at each time: Blackout_Fast, then Default from 400 ms. */
const cueAt = (t: number): number => (t >= 400 ? DEFAULT : BLACKOUT_FAST)

type Line = Record<string, unknown>

/** A capture's NDJSON: a frame every 50 ms to 1000 ms, a duplicate of the 750 ms beat, a marker. */
function captureLines(): Line[] {
  const lines: Line[] = [
    {
      format: 'photonics-game-capture',
      version: 1,
      source: 'yarg',
      port: 36107,
      recordedAt: '2026-01-01T00:00:00.000Z',
      note: 'synthetic',
    },
  ]
  for (let t = 0; t <= 1000; t += 50) {
    const datagram = frame({ lightingCue: cueAt(t), ...CHANGES[t] })
    lines.push({ t, s: 0, d: datagram.toString('base64') })
    if (t === 750) lines.push({ t: 751, s: 1, d: datagram.toString('base64') })
    if (t === 800) lines.push({ t: 820, mark: 1, text: 'chorus' })
  }
  return lines
}

const ndjson = (lines: Line[]): Buffer =>
  Buffer.from(lines.map((line) => JSON.stringify(line)).join('\n') + '\n')

const OPTIONS: CueSimulatorOptions = {
  library: 'yarg-stagekit',
  frontCount: 4,
  backCount: 4,
  sampleIntervalMs: 50,
}

let sim: CueSimulator | null = null

afterEach(() => {
  sim?.dispose()
  sim = null
})

async function replay(
  flags: Record<string, string> = {},
  options: Partial<CueSimulatorOptions> = {},
  contents: Buffer = ndjson(captureLines()),
): Promise<SimTimeline> {
  const window = readCaptureWindow('capture.ndjson', contents, flags)
  sim = await CueSimulator.create({ ...OPTIONS, ...options })
  return sim.runCapture(window)
}

const eventsAt = (timeline: SimTimeline, timeMs: number): string[] =>
  timeline.samples.find((sample) => sample.timeMs === timeMs)?.events ?? []

const lit = (light: SimLightSample | null): boolean =>
  light !== null && light.intensity * light.opacity > 0 && light.red + light.green + light.blue > 0

const anyLit = (sample: SimSample): boolean => Object.values(sample.lights).some(lit)

describe('CueSimulator capture replay', () => {
  it('lists the game events each row covers, with a duplicate dropped before it is read', async () => {
    const timeline = await replay()
    expect(eventsAt(timeline, 0)).toEqual([
      'scene Gameplay',
      'pause Unpaused',
      'venue Small',
      'bpm 120',
      'cue Blackout_Fast',
    ])
    expect(eventsAt(timeline, 400)).toEqual(['cue Default'])
    expect(eventsAt(timeline, 500)).toEqual(['measure'])
    expect(eventsAt(timeline, 600)).toEqual(['keyframe next'])
    expect(eventsAt(timeline, 650)).toEqual(['guitar x2', 'drum kick'])
    expect(eventsAt(timeline, 700)).toEqual(['vocal on'])
    expect(eventsAt(timeline, 750)).toEqual(['beat'])
    expect(eventsAt(timeline, 800)).toEqual(['star power 1 on'])
    expect(eventsAt(timeline, 850)).toEqual(['mark 1 "chorus"', 'vocal off'])
    expect(eventsAt(timeline, 900)).toEqual(['bpm 140', 'star power 1 off'])
    expect(timeline.capture).toMatchObject({ datagrams: 22, duplicates: 1, frames: 21 })
  })

  it('lights the rig for the chart cue at its recorded offset', async () => {
    const timeline = await replay({}, { sampling: 'publish' })
    const firstLit = timeline.samples.find(anyLit)
    expect(firstLit).toBeDefined()
    expect(firstLit?.timeMs).toBeGreaterThanOrEqual(400)
    expect(firstLit?.timeMs).toBeLessThan(450)
    expect(timeline.samples.filter((sample) => sample.timeMs < 400).some(anyLit)).toBe(false)
  })

  it('heads the timeline with the capture, its window and what its frames carry', async () => {
    const timeline = await replay()
    expect(timeline.capture && captureHeaderLines(timeline.capture)).toEqual([
      'Capture capture.ndjson · recorded 2026-01-01T00:00:00.000Z · note "synthetic"',
      'Window 0ms to 1000ms (1000ms) · 22 datagrams · 1 duplicates dropped · 0 rejected · 0 shutdowns · 1 markers',
      '120 to 140 BPM · venue Small · 2 players as the frames carry them',
      'Star power entries per frame: 2 in 21 frames',
    ])
  })

  it('runs from the window start to its end, by time or by marker', async () => {
    const byTime = await replay({ from: '300', to: '700' })
    expect(byTime.durationMs).toBe(400)
    expect(byTime.samples.at(-1)?.timeMs).toBe(400)
    expect(eventsAt(byTime, 100)).toEqual(['cue Default'])
    sim?.dispose()

    const byMark = await replay({ 'from-mark': '1' })
    expect(byMark.durationMs).toBe(180)
    expect(eventsAt(byMark, 0)).toEqual(['mark 1 "chorus"'])
    expect(eventsAt(byMark, 50)).toEqual([
      'scene Gameplay',
      'pause Unpaused',
      'venue Small',
      'bpm 120',
      'cue Default',
      'star power 1 on',
    ])
    expect(byMark.capture).toMatchObject({ startMs: 820, endMs: 1000, fromMark: 1 })
  })

  it('reads a gzipped capture as the plain one', async () => {
    const timeline = await replay({ to: '450' }, {}, gzipSync(ndjson(captureLines())))
    expect(eventsAt(timeline, 400)).toEqual(['cue Default'])
  })
})

describe('capture flags', () => {
  const check = (flags: Record<string, string>, bools: string[] = []): void =>
    checkCaptureFlags(flags, new Set(bools))

  it('refuses the scenario flags beside --capture', () => {
    expect(() => check({ capture: 'c.ndjson', cue: 'Verse', bpm: '120' })).toThrow(
      "--capture plays the capture's own cues, tempo and venue, so it does not take --cue, --bpm",
    )
    expect(() => check({ capture: 'c.ndjson' }, ['scenario'])).toThrow('--scenario')
  })

  it('refuses a domain other than yarg, a window without a capture and a capture without a file', () => {
    expect(() => check({ capture: 'c.ndjson', domain: 'rb3' })).toThrow(
      '--capture replays YARG captures only, so it does not take --domain rb3',
    )
    expect(() => check({ 'from-mark': '1' })).toThrow(
      '--from-mark picks part of a capture, so it needs --capture',
    )
    expect(() => check({}, ['capture'])).toThrow('--capture needs a capture file')
    expect(() => check({ capture: 'c.ndjson', library: 'yarg-stagekit' })).not.toThrow()
  })

  it('refuses an RB3 capture, a missing marker and a bad window number', () => {
    const rb3 = captureLines().map((line, i) => (i === 0 ? { ...line, source: 'rb3' } : line))
    expect(() => readCaptureWindow('c.ndjson', ndjson(rb3), {})).toThrow(
      'The capture is from rb3, and --capture replays YARG captures only',
    )
    expect(() => readCaptureWindow('c.ndjson', ndjson(captureLines()), { 'to-mark': '2' })).toThrow(
      'Marker 2 is not in the capture, which has markers 1',
    )
    expect(() => readCaptureWindow('c.ndjson', ndjson(captureLines()), { from: 'soon' })).toThrow(
      "--from must be a number of 0 or more, not 'soon'",
    )
  })
})
