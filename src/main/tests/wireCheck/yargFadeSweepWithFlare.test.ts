import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import type { WireScenario } from '../../wireCheck/wireScenario'
import { runWireScenario } from '../../wireCheck/runWireScenario'
import { capEffectTriggers } from '../../../photonics-dmx/tests/helpers/effectTriggerCap'
import { withSecondarySweep } from '../../../photonics-dmx/tests/helpers/secondarySweep'

let mockAppData = ''

jest.mock('electron', () => ({
  app: { getPath: () => mockAppData, isPackaged: false },
}))

jest.setTimeout(60000)

const CAP = 2000

const lights = Array.from(
  { length: 8 },
  (_, i): { id: string; template: string; group: 'front' | 'back'; address: number } => ({
    id: `L${i}`,
    template: 'par',
    group: i < 4 ? 'front' : 'back',
    address: 1 + i * 4,
  }),
)

const rig: WireScenario['rig'] = {
  strobeType: 'AllCapable',
  templates: [
    { id: 'par', fixture: 'rgb', channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 } },
  ],
  lights,
}

/** One send at the scenarios' 44 Hz output. */
const SEND_MS = 1000 / 44

type Step = { cue: string; durationMs: number; keyframeEveryMs?: number }
type Rgb = [number, number, number]

const YARG_FADE = 'cues/yarg/yarg-fade.json'

/** The bundled yarg-fade library with its Sweep as a secondary look, as a scenario's cue files. */
function secondarySweep(): WireScenario['cueFiles'] {
  const bundled = path.join(__dirname, '../../../../resources/defaults/node-data', YARG_FADE)
  return { [YARG_FADE]: withSecondarySweep(JSON.parse(fs.readFileSync(bundled, 'utf8'))) }
}

/**
 * Plays each yarg-fade cue in turn, the last one marked, and counts the effect triggers on the
 * way. A step with `keyframeEveryMs` carries a keyframe that often, and `cueFiles` lays its
 * libraries over the bundled ones.
 */
async function play(steps: Step[], cueFiles?: WireScenario['cueFiles']) {
  const cap = capEffectTriggers(CAP)
  try {
    const recording = await runWireScenario(
      {
        name: `yarg-fade-${steps.map(({ cue }) => cue).join('-')}`,
        rig,
        yargLibrary: 'yarg-fade',
        ...(cueFiles ? { cueFiles } : {}),
        outputRateHz: 44,
        steps: steps.map(({ cue, durationMs, keyframeEveryMs }, index) => ({
          type: 'yarg',
          cue,
          durationMs,
          ...(index === steps.length - 1 ? { mark: 'last' } : {}),
          ...(keyframeEveryMs
            ? {
                events: Array.from({ length: Math.ceil(durationMs / keyframeEveryMs) }, (_, i) => ({
                  atMs: i * keyframeEveryMs,
                  event: 'keyframe-next',
                })),
              }
            : {}),
        })),
      },
      mockAppData,
    )
    return { recording, triggers: cap.count() }
  } finally {
    cap.restore()
  }
}

type Recording = Awaited<ReturnType<typeof play>>['recording']

/** Each send from `fromMs` on, as every light's colour in rig order. */
function colours(recording: Recording, fromMs: number): Rgb[][] {
  return recording.sends
    .filter((send) => send.ms >= fromMs)
    .map((send) =>
      lights.map((light): Rgb => {
        const at = (offset: number): number => send.buffer[light.address + offset] ?? 0
        return [at(1), at(2), at(3)]
      }),
    )
}

const isWhite = ([r, g, b]: Rgb): boolean => r > 150 && g > 150 && b > 150
const isRed = ([r, g]: Rgb): boolean => r > 150 && g < 60
const isDark = ([r, g, b]: Rgb): boolean => r < 60 && g < 60 && b < 60

/** Each light's count of sends in `frames` whose colour passes `test`, in rig order. */
function litCounts(frames: Rgb[][], test: (rgb: Rgb) => boolean): number[] {
  return lights.map((_, light) => frames.filter((frame) => test(frame[light])).length)
}

/** Sends with one to three lights white, the head of a beam crossing the rig. */
function beamHeads(frames: Rgb[][]): number {
  return frames.filter((frame) => {
    const white = frame.filter(isWhite).length
    return white >= 1 && white <= 3
  }).length
}

/** Sends one frame apart that put the rig back as it was two sends before. */
function flips(recording: Recording): number {
  const { sends } = recording
  const same = (a: Record<number, number>, b: Record<number, number>): boolean =>
    JSON.stringify(a) === JSON.stringify(b)
  return sends.filter(
    (send, i) =>
      i >= 2 &&
      send.ms - sends[i - 2].ms <= 2 * SEND_MS + 1 &&
      same(send.buffer, sends[i - 2].buffer) &&
      !same(send.buffer, sends[i - 1].buffer),
  ).length
}

describe('yarg-fade Sweep with a Flare on the wire', () => {
  beforeEach(() => {
    mockAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'yarg-fade-sweep-'))
  })

  afterEach(() => {
    fs.rmSync(mockAppData, { recursive: true, force: true })
  })

  it.each([
    ['Flare_Fast', 'Sweep'],
    ['Sweep', 'Flare_Fast'],
  ])('finish %s for 1230 ms then %s on eight lights', async (first, second) => {
    const { triggers } = await play([
      { cue: first, durationMs: 1230 },
      { cue: second, durationMs: 1200 },
    ])

    expect(triggers).toBeLessThan(100)
  })

  it('show both beams on every light with a secondary Sweep over Flare_Fast', async () => {
    const { recording } = await play(
      [
        { cue: 'Flare_Fast', durationMs: 1230 },
        { cue: 'Sweep', durationMs: 3000 },
      ],
      secondarySweep(),
    )
    const frames = colours(recording, recording.marks.last + 1000)

    expect(litCounts(frames, isWhite).every((count) => count > 0)).toBe(true)
    expect(litCounts(frames, isRed).every((count) => count > 0)).toBe(true)
    expect(beamHeads(frames)).toBeGreaterThan(0)
    expect(flips(recording)).toBe(0)
  })

  it('show the white beam alone once Flare_Fast follows a secondary Sweep', async () => {
    const { recording } = await play(
      [
        { cue: 'Sweep', durationMs: 1230 },
        { cue: 'Flare_Fast', durationMs: 3000 },
      ],
      secondarySweep(),
    )
    const frames = colours(recording, recording.marks.last + 1000)

    expect(litCounts(frames, isWhite).every((count) => count > 0)).toBe(true)
    expect(litCounts(frames, isRed).every((count) => count === 0)).toBe(true)
    expect(flips(recording)).toBe(0)
  })

  it.each([
    ['Flare_Slow', 'Sweep'],
    ['Sweep', 'Flare_Slow'],
  ])(
    'move the dark gap over every light when %s plays before %s with the Sweep secondary',
    async (first, second) => {
      const { recording } = await play(
        [
          { cue: first, durationMs: 1230 },
          { cue: second, durationMs: 4000 },
        ],
        secondarySweep(),
      )
      const frames = colours(recording, recording.marks.last + 1000)

      expect(litCounts(frames, isDark).every((count) => count > 0)).toBe(true)
      expect(flips(recording)).toBe(0)
    },
  )

  it('replace the white beam with Stomp blooms on a dark stage', async () => {
    const { recording } = await play([
      { cue: 'Flare_Fast', durationMs: 1230 },
      { cue: 'Stomp', durationMs: 3000, keyframeEveryMs: 500 },
    ])
    const frames = colours(recording, recording.marks.last + 1000)

    expect(beamHeads(frames)).toBe(0)
    expect(frames.some((frame) => frame.every(isWhite))).toBe(true)
    expect(frames.some((frame) => frame.every(isDark))).toBe(true)
    expect(flips(recording)).toBe(0)
  })

  it('never flip the rig between frames from Sweep to the Flares and back', async () => {
    const { recording, triggers } = await play([
      { cue: 'Sweep', durationMs: 1230 },
      { cue: 'Flare_Fast', durationMs: 2000 },
      { cue: 'Flare_Slow', durationMs: 3000 },
      { cue: 'Flare_Fast', durationMs: 2000 },
    ])

    expect(triggers).toBeLessThan(100)
    expect(flips(recording)).toBe(0)
  })
})
