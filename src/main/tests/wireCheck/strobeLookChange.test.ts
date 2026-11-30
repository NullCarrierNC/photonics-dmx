import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterEach, beforeEach, describe, it, jest } from '@jest/globals'
import type { WireScenario } from '../../wireCheck/wireScenario'
import type { WireSend } from '../../../photonics-dmx/sim/wire/WireRun'
import { runWireScenario } from '../../wireCheck/runWireScenario'
import { expectSteadyStrobe } from '../helpers/steadyStrobe'
import { firstFlashMs } from '../../../photonics-dmx/controllers/outputPacing'

let mockAppData = ''

jest.mock('electron', () => ({
  app: { getPath: () => mockAppData, isPackaged: false },
}))

/** RB3 game mode, rotating between two groups on a short dwell. */
jest.mock('../../../photonics-dmx/processors/Rb3StageKitCueProcessor', () => {
  const actual = jest.requireActual<
    typeof import('../../../photonics-dmx/processors/Rb3StageKitCueProcessor')
  >('../../../photonics-dmx/processors/Rb3StageKitCueProcessor')
  class Rb3StageKitCueProcessor extends actual.Rb3StageKitCueProcessor {
    constructor(
      ...[runtime, options]: ConstructorParameters<typeof actual.Rb3StageKitCueProcessor>
    ) {
      super(runtime, {
        ...options,
        getLightingSwitchDurationRangeSec: () => ({ min: 0.3, max: 0.3 }),
        getMotionSwitchDurationRangeSec: () => ({ min: 0.3, max: 0.3 }),
        getPrimaryGroupPool: () => ['rb3-stagekit', 'rb3-glow'],
        getRotationEnabled: () => true,
      })
    }
  }
  return { ...actual, Rb3StageKitCueProcessor }
})

jest.setTimeout(120000)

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

/** One send at the scenarios' 44 Hz output, as close as two flashes can be told apart. */
const SEND_MS = 1000 / 44
/** The wire runs' sequencer frame. */
const FRAME_MS = 10

/** Light A's white spans after the strobe mark, each from its first white send to the next dark. */
function whiteSpans(
  sends: WireSend[],
  startMs: number,
  untilMs: number,
): { on: number; off: number }[] {
  const shown = sends
    .filter((send) => send.ms >= startMs)
    .map((send) => ({
      ms: send.ms - startMs,
      white: [2, 3, 4].every((channel) => (send.buffer[channel] ?? 0) > 200),
    }))
  const spans: { on: number; off: number }[] = []
  for (const [i, send] of shown.entries()) {
    if (!send.white || shown[i - 1]?.white || send.ms >= untilMs) continue
    const off = shown.slice(i).find((later) => !later.white)
    spans.push({ on: send.ms, off: off?.ms ?? Infinity })
  }
  return spans
}

describe('a held strobe across a look change', () => {
  beforeEach(() => {
    mockAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'strobe-look-change-'))
  })

  afterEach(() => {
    fs.rmSync(mockAppData, { recursive: true, force: true })
  })

  it.each([34, 67, 100, 134, 167, 200, 234])(
    'keeps YARG Strobe_Medium at 160 BPM on its period when the lighting cue changes %i ms in',
    async (changeMs) => {
      const recording = await runWireScenario(
        {
          name: `yarg-look-change-${changeMs}`,
          rig,
          yargLibrary: 'yarg-stagekit',
          outputRateHz: 44,
          steps: [
            { type: 'yarg', cue: 'Cool_Manual', bpm: 160, durationMs: 600 },
            {
              type: 'yarg',
              cue: 'Cool_Manual',
              bpm: 160,
              strobe: 'Strobe_Medium',
              durationMs: changeMs,
              mark: 'strobe',
            },
            {
              type: 'yarg',
              cue: 'Warm_Manual',
              bpm: 160,
              strobe: 'Strobe_Medium',
              durationMs: 1000,
            },
          ],
        },
        mockAppData,
      )

      // One flash every 24th note at 160 BPM, the first lit half held for the first flash.
      const halfMs = 31.25
      expectSteadyStrobe(whiteSpans(recording.sends, recording.marks.strobe, 900), {
        periodMs: 2 * halfMs,
        firstIntervalMs: Math.max(halfMs, firstFlashMs(FRAME_MS, 44)) + halfMs,
        sendMs: SEND_MS,
        windowMs: 900,
        shortestDarkMs: SEND_MS - FRAME_MS,
      })
    },
  )

  const rotationCases = (['slow', 'medium'] as const).flatMap((strobe) =>
    [97, 173].flatMap((chaseMs) =>
      [0, 45, 91, 136, 181].map((offsetMs): ['slow' | 'medium', number, number] => [
        strobe,
        chaseMs,
        offsetMs,
      ]),
    ),
  )

  it.each(rotationCases)(
    'keeps an RB3 %s strobe on its period through rotations on a %i ms Light 1 chase from %i ms',
    async (strobe, chaseMs, offsetMs) => {
      const chase = []
      for (let at = offsetMs, lit = false; at < 2400; at += chaseMs, lit = !lit) {
        chase.push({ atMs: at, bank: 'blue' as const, leds: lit ? 0x01 : 0x02 })
      }
      const recording = await runWireScenario(
        {
          name: `rb3-rotation-${strobe}-${chaseMs}-${offsetMs}`,
          rig,
          rb3Mode: 'cue',
          outputRateHz: 44,
          steps: [
            { type: 'rb3', stageKit: [{ atMs: 0, bank: 'blue', leds: 0x02 }], durationMs: 400 },
            {
              type: 'rb3',
              stageKit: [{ atMs: 0, strobe }, ...chase, { atMs: 2400, strobe: 'off' }],
              durationMs: 2600,
              mark: 'strobe',
            },
          ],
        },
        mockAppData,
      )

      // RB3's fixed strobe halves, each drawn on whole frames, the first lit half held for the
      // first flash.
      const halfMs = strobe === 'slow' ? 60 : 45
      const inFrames = (ms: number): number => Math.ceil(ms / FRAME_MS) * FRAME_MS
      expectSteadyStrobe(whiteSpans(recording.sends, recording.marks.strobe, 2400), {
        periodMs: 2 * halfMs,
        firstIntervalMs: inFrames(Math.max(halfMs, firstFlashMs(FRAME_MS, 44))) + inFrames(halfMs),
        sendMs: SEND_MS,
        windowMs: 2400,
        shortestDarkMs: SEND_MS - FRAME_MS,
      })
    },
  )
})
