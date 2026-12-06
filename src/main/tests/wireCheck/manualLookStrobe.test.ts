import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { firstFlashMs, shortestStrobeHalfMs } from '../../../photonics-dmx/controllers/outputPacing'
import type { StrobeState } from '../../../photonics-dmx/cues/types/cueTypes'
import type { WireSend } from '../../../photonics-dmx/sim/wire/WireRun'
import type { WireScenario } from '../../wireCheck/wireScenario'
import { runWireScenario } from '../../wireCheck/runWireScenario'
import { expectSteadyStrobe, type StrobeSpan } from '../helpers/steadyStrobe'

let mockAppData = ''

jest.mock('electron', () => ({
  app: { getPath: () => mockAppData, isPackaged: false },
}))

jest.setTimeout(120000)

/** A is a front PAR marked "Use as strobe", B to D plain front PARs. */
const rig: WireScenario['rig'] = {
  strobeType: 'AllCapable',
  templates: [
    { id: 'par', fixture: 'rgb', channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 } },
  ],
  lights: [
    { id: 'A', template: 'par', group: 'front', address: 1, strobe: true },
    { id: 'B', template: 'par', group: 'front', address: 5 },
    { id: 'C', template: 'par', group: 'front', address: 9 },
    { id: 'D', template: 'par', group: 'front', address: 13 },
  ],
}

const A = 1
const UNDER = [5, 9, 13]

/** One send at the scenarios' 44 Hz output, as close as two flashes can be told apart. */
const SEND_MS = 1000 / 44
/** The wire runs' sequencer frame. */
const FRAME_MS = 10
/** A tempo where Strobe Fastest's lit half is the shortest strobe half. */
const BPM = 160

/** The note value each strobe holds lit and then dark, 16 being a 16th note. */
const NOTE = {
  Strobe_Slow: 16,
  Strobe_Medium: 24,
  Strobe_Fast: 32,
  Strobe_Fastest: 64,
} satisfies Partial<Record<StrobeState, number>>

/** Keyframes into the strobe step, the first on the frame the strobe starts. */
const KEYFRAMES_MS = [0, 400, 800, 1200]
const STROBE_MS = 1600

type Recording = Awaited<ReturnType<typeof runWireScenario>>

/**
 * The manual look stepped by a keyframe before the strobe, on each of {@link KEYFRAMES_MS} while
 * `strobe` is held, and once more after it stops. With no strobe, the same look on its own.
 */
function play(look: string, strobe?: StrobeState): Promise<Recording> {
  const step = { type: 'yarg', cue: look, bpm: BPM } as const
  const keyframe = (atMs: number): { atMs: number; event: string } => ({
    atMs,
    event: 'keyframe-next',
  })
  return runWireScenario(
    {
      name: `${look}-${strobe ?? 'no-strobe'}`,
      rig,
      yargLibrary: 'yarg-stagekit',
      outputRateHz: 44,
      steps: [
        { ...step, events: [keyframe(300)], durationMs: 600 },
        {
          ...step,
          strobe,
          events: KEYFRAMES_MS.map(keyframe),
          durationMs: STROBE_MS,
          mark: 'strobe',
        },
        { ...step, events: [keyframe(300)], durationMs: 600, mark: 'off' },
      ],
    },
    mockAppData,
  )
}

function lightIn(send: WireSend | undefined, address: number): number[] {
  return [0, 1, 2, 3].map((offset) => send?.buffer[address + offset] ?? 0)
}

/** The light at `address` as the wire held it at `ms`. */
function heldAt(sends: WireSend[], address: number, ms: number): number[] {
  return lightIn(sends.filter((send) => send.ms <= ms).at(-1), address)
}

/** Whether light A's red, green and blue are all lit, as only a flash lights them. */
function white(send: WireSend): boolean {
  return [1, 2, 3].every((offset) => (send.buffer[A + offset] ?? 0) > 200)
}

/** Light A's white spans from `startMs`, each from its first white send to the next dark one. */
function whiteSpans(sends: WireSend[], startMs: number, untilMs: number): StrobeSpan[] {
  const shown = sends.filter((send) => send.ms >= startMs)
  const spans: StrobeSpan[] = []
  for (const [i, send] of shown.entries()) {
    if (!white(send) || (i > 0 && white(shown[i - 1])) || send.ms >= untilMs) continue
    const off = shown.slice(i).find((later) => !white(later))
    spans.push({ on: send.ms - startMs, off: (off?.ms ?? Infinity) - startMs })
  }
  return spans
}

type Strobe = keyof typeof NOTE

const cases = (['Warm_Manual', 'Cool_Manual'] as const).flatMap((look) =>
  (Object.keys(NOTE) as Strobe[]).map((strobe): [Strobe, string] => [strobe, look]),
)

describe('a strobe over a Stage Kit manual look stepped by keyframes', () => {
  beforeEach(() => {
    mockAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'manual-look-strobe-'))
  })

  afterEach(() => {
    fs.rmSync(mockAppData, { recursive: true, force: true })
  })

  it.each(cases)('flashes %s at its rate over %s as the look steps', async (strobe, look) => {
    const alone = await play(look)
    const held = await play(look, strobe)
    const start = held.marks.strobe
    const stop = held.marks.off

    // Each keyframe steps the look.
    for (const atMs of KEYFRAMES_MS.map((ms) => start + ms)) {
      const before = [A, ...UNDER].map((light) => heldAt(alone.sends, light, atMs - FRAME_MS))
      const after = [A, ...UNDER].map((light) => heldAt(alone.sends, light, atMs + 100))
      expect(after).not.toEqual(before)
    }

    // The lights the strobe leaves alone show the look as it is with no strobe.
    for (const send of held.sends) {
      const shown = UNDER.map((light) => lightIn(send, light))
      const lookAlone = UNDER.map((light) => heldAt(alone.sends, light, send.ms))
      expect([send.ms, shown]).toEqual([send.ms, lookAlone])
    }

    const halfMs = Math.max(240000 / (BPM * NOTE[strobe]), shortestStrobeHalfMs(FRAME_MS, 44))
    expectSteadyStrobe(whiteSpans(held.sends, start, stop), {
      periodMs: 2 * halfMs,
      firstIntervalMs: Math.max(halfMs, firstFlashMs(FRAME_MS, 44)) + halfMs,
      sendMs: SEND_MS,
      windowMs: stop - start,
      // A Fast or Fastest dark half is shorter than two sends and reaches the wire in one. Send
      // times are recorded in whole ms.
      shortestDarkMs: Math.floor(SEND_MS),
    })

    // Between flashes the strobe light shows the look under it.
    const between = held.sends.filter((send) => send.ms >= start && send.ms < stop && !white(send))
    expect(between.length).toBeGreaterThan(0)
    for (const send of between) {
      expect([send.ms, lightIn(send, A)]).toEqual([send.ms, heldAt(alone.sends, A, send.ms)])
    }

    // Once the strobe stops, the wire is as it is with no strobe.
    const settled = (recording: Recording): WireSend[] =>
      recording.sends.filter((send) => send.ms >= stop + 200)
    expect(settled(held)).toEqual(settled(alone))
  })
})
