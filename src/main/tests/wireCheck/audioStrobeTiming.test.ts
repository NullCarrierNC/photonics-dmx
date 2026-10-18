import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import type { WireScenario } from '../../wireCheck/wireScenario'
import { runWireScenario } from '../../wireCheck/runWireScenario'
import { expectSteadyStrobe } from '../helpers/steadyStrobe'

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
 * Light A's white sends from the strobe frame, as ms after it. The cool look runs alone for
 * `leadMs`, the frames carry `strobe` for `strobeMs`, from a beat unless `between` beats, then run
 * on without one for 600 ms, each step starting on a beat. With `change`, the look turns warm once
 * that many ms of the strobe have passed. With `then`, the frames carry that strobe between beats
 * for 400 ms after it.
 */
async function whiteSends(
  strobe: string,
  strobeMs: number,
  leadMs: number,
  {
    between = false,
    change = strobeMs,
    cueFiles,
    then,
  }: {
    between?: boolean
    change?: number
    cueFiles?: WireScenario['cueFiles']
    then?: string
  } = {},
): Promise<{ ms: number; white: boolean }[]> {
  const step = (durationMs: number, cue = 'audio-sk-cool-auto', bpm = 120) =>
    ({ type: 'audio', cue, level: 0.6, bpm, durationMs }) as const
  const after = change < strobeMs ? 'audio-sk-warm-auto' : 'audio-sk-cool-auto'
  const recording = await runWireScenario(
    {
      name: `audio-${strobe}-${strobeMs}-${leadMs}-${between}-${change}-${then}`,
      rig,
      audioLibrary: 'audio-stagekit',
      outputRateHz: 44,
      cueFiles,
      steps: [
        step(leadMs),
        { ...step(change, 'audio-sk-cool-auto', between ? 0 : 120), strobe, mark: 'strobe' },
        ...(change < strobeMs ? [{ ...step(strobeMs - change, after), strobe }] : []),
        ...(then ? [{ ...step(400, after, 0), strobe: then }] : []),
        step(600, after),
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

const STAGE_KIT_AUDIO = 'cues/audio/audio-stagekit.json'

/** Stage Kit Audio with Strobe Medium flashing on each call, from its first frame. */
function strobeMediumOnItsCall(): Record<string, unknown> {
  const library = JSON.parse(
    fs.readFileSync(
      path.join(__dirname, '../../../../resources/defaults/node-data', STAGE_KIT_AUDIO),
      'utf-8',
    ),
  )
  const strobe = library.cues.find(
    (cue: { cueTypeId: string }) => cue.cueTypeId === 'audio-sk-strobe-medium',
  )
  for (const event of strobe.nodes.events) event.eventType = 'cue-called'
  return library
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

  it.each(STROBES.filter((strobe) => strobe !== 'audio-sk-strobe-medium'))(
    'show audio-sk-strobe-medium strobed for one frame on a beat for two sends when %s follows it',
    async (then) => {
      const spans = whiteSpans(
        await whiteSends('audio-sk-strobe-medium', AUDIO_FRAME_MS, 300, { then }),
      )

      expect(spans).toHaveLength(1)
      expect(spans[0].off - spans[0].on).toBeGreaterThanOrEqual(2 * SEND_MS)
    },
  )

  it('keep a replaced strobe off when strobes are disabled and enabled during its first flash', async () => {
    const step = (durationMs: number, bpm = 120) =>
      ({ type: 'audio', cue: 'audio-sk-cool-auto', level: 0.6, bpm, durationMs }) as const
    const recording = await runWireScenario(
      {
        name: 'audio-replaced-strobe-disabled',
        rig,
        audioLibrary: 'audio-stagekit',
        outputRateHz: 20,
        steps: [
          step(300),
          { ...step(AUDIO_FRAME_MS), strobe: 'audio-sk-strobe-medium' },
          { ...step(2 * AUDIO_FRAME_MS, 0), strobe: 'audio-sk-strobe-fast' },
          { type: 'master', strobeOutputEnabled: false },
          { ...step(AUDIO_FRAME_MS, 0), strobe: 'audio-sk-strobe-fast' },
          { type: 'master', strobeOutputEnabled: true, mark: 'enabled' },
          { ...step(400, 0), strobe: 'audio-sk-strobe-fast' },
        ],
      },
      mockAppData,
    )

    const enabled = recording.marks.enabled
    const white = recording.sends.filter(
      (send) => send.ms >= enabled && [2, 3, 4].every((ch) => (send.buffer[ch] ?? 0) > 200),
    )
    expect(white).toEqual([])
  })

  it.each(STROBES)('show no flash for %s strobed for one frame between beats', async (strobe) => {
    expect(whiteSpans(await whiteSends(strobe, AUDIO_FRAME_MS, 300, { between: true }))).toEqual([])
  })

  it('show a strobe that flashes on its call, strobed for one frame between beats, for two sends', async () => {
    const spans = whiteSpans(
      await whiteSends('audio-sk-strobe-medium', AUDIO_FRAME_MS, 300, {
        between: true,
        cueFiles: { [STAGE_KIT_AUDIO]: strobeMediumOnItsCall() },
      }),
    )

    expect(spans).toHaveLength(1)
    expect(spans[0].off - spans[0].on).toBeGreaterThanOrEqual(2 * SEND_MS)
  })

  it.each([50, 120, 200, 260])(
    'keep audio-sk-strobe-medium on its period when the look changes %i ms in',
    async (change) => {
      const spans = whiteSpans(
        await whiteSends('audio-sk-strobe-medium', 1500, 300, { change }),
      ).filter(({ on }) => on < 1400)

      // Fading in for 20 ms, lit for 80, then fading out over 200.
      expectSteadyStrobe(spans, { periodMs: 300, sendMs: SEND_MS, windowMs: 1400 })
    },
  )
})
