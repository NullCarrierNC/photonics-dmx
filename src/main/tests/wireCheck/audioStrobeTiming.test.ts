import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import type { WireScenario } from '../../wireCheck/wireScenario'
import { runWireScenario } from '../../wireCheck/runWireScenario'

let mockAppData = ''

jest.mock('electron', () => ({
  app: { getPath: () => mockAppData, isPackaged: false },
}))

jest.setTimeout(60000)

const rig: WireScenario['rig'] = {
  strobeType: 'AllCapable',
  templates: [
    { id: 'par', fixture: 'rgb', channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 } },
  ],
  lights: [
    { id: 'A', template: 'par', group: 'front', address: 1, strobe: true },
    { id: 'B', template: 'par', group: 'front', address: 5 },
  ],
}

/** One send at the scenarios' 44 Hz output, as close as two flashes can be told apart. */
const SEND_MS = 1000 / 44
/** One audio analysis frame. */
const AUDIO_FRAME_MS = 1000 / 60

const STROBES = [
  'audio-sk-strobe-slow',
  'audio-sk-strobe-medium',
  'audio-sk-strobe-fast',
  'audio-sk-strobe-fastest',
]

/**
 * Light A's white sends from the strobe frame, as ms after it. The look runs alone for `leadMs`,
 * the frames carry `strobe` for `strobeMs`, from a beat when `onBeat`, then run on without one for
 * 600 ms, each step starting on a beat.
 */
async function whiteSends(
  strobe: string,
  strobeMs: number,
  leadMs: number,
  onBeat = true,
): Promise<{ ms: number; white: boolean }[]> {
  const step = (durationMs: number, bpm = 120) =>
    ({ type: 'audio', cue: 'audio-sk-cool-auto', level: 0.6, bpm, durationMs }) as const
  const recording = await runWireScenario(
    {
      name: `audio-${strobe}-${strobeMs}-${leadMs}-${onBeat}`,
      rig,
      audioLibrary: 'audio-stagekit',
      outputRateHz: 44,
      steps: [
        step(leadMs),
        { ...step(strobeMs, onBeat ? 120 : 0), strobe, mark: 'strobe' },
        step(600),
      ],
    },
    mockAppData,
  )
  const start = recording.marks.strobe
  return recording.sends
    .filter((send) => send.ms >= start)
    .map((send) => ({
      ms: send.ms - start,
      white: [2, 3, 4].every((channel) => (send.buffer[channel] ?? 0) > 200),
    }))
}

/** Light A's white spans on the wire, each from its first white send to the next send that is not. */
function whiteSpans(sends: { ms: number; white: boolean }[]): { on: number; off: number }[] {
  const spans: { on: number; off: number }[] = []
  for (const [i, send] of sends.entries()) {
    if (!send.white || sends[i - 1]?.white) continue
    const off = sends.slice(i).find((later) => !later.white)
    spans.push({ on: send.ms, off: off?.ms ?? Infinity })
  }
  return spans
}

describe('Stage Kit Audio strobe flashes', () => {
  beforeEach(() => {
    mockAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'audio-strobe-timing-'))
  })

  afterEach(() => {
    fs.rmSync(mockAppData, { recursive: true, force: true })
  })

  const oneFrameCases = STROBES.flatMap((strobe) =>
    [300, 310, 320, 330, 340].map((leadMs): [string, number] => [strobe, leadMs]),
  )

  it.each(oneFrameCases)(
    'show %s strobed for one frame on a beat for two sends, %i ms into the look',
    async (strobe, leadMs) => {
      const spans = whiteSpans(await whiteSends(strobe, AUDIO_FRAME_MS, leadMs))

      expect(spans).toHaveLength(1)
      expect(spans[0].off - spans[0].on).toBeGreaterThanOrEqual(2 * SEND_MS)
    },
  )

  it.each(STROBES)('show no flash for %s strobed for one frame between beats', async (strobe) => {
    expect(whiteSpans(await whiteSends(strobe, AUDIO_FRAME_MS, 300, false))).toEqual([])
  })
})
