import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import type { WireScenario } from '../../wireCheck/wireScenario'
import { runWireScenario } from '../../wireCheck/runWireScenario'
import { expectSteadyStrobe } from '../helpers/steadyStrobe'
import { capEffectTriggers } from '../../../photonics-dmx/tests/helpers/effectTriggerCap'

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
 * that many ms of the strobe have passed. With `then`, the frames carry that strobe for 400 ms
 * after it, between beats unless `thenBpm` gives them a tempo. With `held`, the last 600 ms carry
 * the strobe too.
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
    thenBpm = 0,
    held = false,
  }: {
    between?: boolean
    change?: number
    cueFiles?: WireScenario['cueFiles']
    then?: string
    thenBpm?: number
    held?: boolean
  } = {},
): Promise<{ ms: number; white: boolean }[]> {
  const step = (durationMs: number, cue = 'audio-sk-cool-auto', bpm = 120) =>
    ({ type: 'audio', cue, level: 0.6, bpm, durationMs }) as const
  const after = change < strobeMs ? 'audio-sk-warm-auto' : 'audio-sk-cool-auto'
  const recording = await runWireScenario(
    {
      name: `audio-${strobe}-${strobeMs}-${leadMs}-${between}-${change}-${then}-${thenBpm}-${held}`,
      rig,
      audioLibrary: 'audio-stagekit',
      outputRateHz: 44,
      cueFiles,
      steps: [
        step(leadMs),
        { ...step(change, 'audio-sk-cool-auto', between ? 0 : 120), strobe, mark: 'strobe' },
        ...(change < strobeMs ? [{ ...step(strobeMs - change, after), strobe }] : []),
        ...(then ? [{ ...step(400, after, thenBpm), strobe: then }] : []),
        { ...step(600, after), ...(held ? { strobe } : {}) },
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

/** The look Strobe Medium submits for its strobe lights when it starts, before any beat. */
const START_LOOKS = {
  none: null,
  clearBlack: { name: 'black', brightness: 'max', opacity: 0, waitFor: 'none', holdMs: 0 },
  dimBlue: { name: 'blue', brightness: 'low', opacity: 1, waitFor: 'none', holdMs: 0 },
  whiteOnBeat: { name: 'white', brightness: 'max', opacity: 1, waitFor: 'beat', holdMs: 200 },
} as const

/**
 * Stage Kit Audio with Strobe Medium also submitting `look` for its strobe lights as it starts.
 * Without `beatFlash`, that look is the only thing it draws.
 */
function strobeMediumWithStartLook(
  look: keyof typeof START_LOOKS,
  beatFlash = true,
): Record<string, unknown> {
  const library = JSON.parse(
    fs.readFileSync(
      path.join(__dirname, '../../../../resources/defaults/node-data', STAGE_KIT_AUDIO),
      'utf-8',
    ),
  )
  const color = START_LOOKS[look]
  if (!color) return library
  const strobe = library.cues.find(
    (cue: { cueTypeId: string }) => cue.cueTypeId === 'audio-sk-strobe-medium',
  )
  const literal = (value: unknown) => ({ source: 'literal', value })
  strobe.nodes.events.push({
    id: 'started',
    type: 'event',
    eventType: 'cue-started',
    triggerMode: 'edge',
    label: 'Cue started',
    threshold: 0.5,
  })
  strobe.nodes.actions.push({
    id: 'start-look',
    type: 'action',
    effectType: 'set-color',
    target: { groups: literal('strobe'), filter: literal('all') },
    color: {
      name: literal(color.name),
      brightness: literal(color.brightness),
      blendMode: literal('replace'),
      opacity: literal(color.opacity),
    },
    timing: {
      waitForCondition: literal(color.waitFor),
      waitForTime: literal(0),
      duration: literal(0),
      waitUntilCondition: literal(color.holdMs > 0 ? 'delay' : 'none'),
      waitUntilTime: literal(color.holdMs),
      easing: literal('linear'),
      level: literal(1),
    },
    layer: literal(150),
  })
  if (!beatFlash) strobe.connections = []
  strobe.connections.push({ from: 'started', to: 'start-look' })
  return library
}

/**
 * Light A's white sends from the strobe frame, as ms after it. The cool look runs alone for
 * 300 ms, then the frames carry `strobe` between beats for `framesBefore` frames, on a beat for
 * one frame, and then run on without it for 600 ms.
 */
async function whiteSendsBeatAfter(
  strobe: string,
  framesBefore: number,
  cueFiles: WireScenario['cueFiles'],
): Promise<{ ms: number; white: boolean }[]> {
  const step = (durationMs: number, bpm = 120) =>
    ({ type: 'audio', cue: 'audio-sk-cool-auto', level: 0.6, bpm, durationMs }) as const
  const recording = await runWireScenario(
    {
      name: `audio-${strobe}-beat-after-${framesBefore}`,
      rig,
      audioLibrary: 'audio-stagekit',
      outputRateHz: 44,
      cueFiles,
      steps: [
        step(300),
        { ...step(framesBefore * AUDIO_FRAME_MS, 0), strobe, mark: 'strobe' },
        { ...step(AUDIO_FRAME_MS), strobe },
        step(600, 0),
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

/**
 * Light A's white sends from the frame `strobe` starts, as ms after it, with every step on beats.
 * The cool look runs alone for 300 ms and then for `beforeMs`, carrying `before` when one is
 * given, before the frames carry `strobe` for 1500 ms.
 */
async function whiteSendsAfter(
  strobe: string,
  before: string | null,
  beforeMs: number,
): Promise<{ ms: number; white: boolean }[]> {
  const step = (durationMs: number) =>
    ({ type: 'audio', cue: 'audio-sk-cool-auto', level: 0.6, bpm: 120, durationMs }) as const
  const recording = await runWireScenario(
    {
      name: `audio-${before}-${beforeMs}-${strobe}`,
      rig,
      audioLibrary: 'audio-stagekit',
      outputRateHz: 44,
      steps: [
        step(300),
        { ...step(beforeMs), ...(before ? { strobe: before } : {}) },
        { ...step(1500), strobe, mark: 'strobe' },
        step(300),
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

/**
 * Light A's white sends from the frame `strobe` is picked again, as ms after it. The cool look runs
 * alone for 300 ms, with `strobe` for `heldMs`, then a frame with no strobe, a frame of `other` and
 * another frame with no strobe, before the frames carry `strobe` for 600 ms. Without `other`
 * those frames carry no strobe either.
 */
async function whiteSendsPickedAgain(
  strobe: string,
  heldMs: number,
  other: string | null,
): Promise<{ ms: number; white: boolean }[]> {
  const step = (durationMs: number, bpm = 120) =>
    ({ type: 'audio', cue: 'audio-sk-cool-auto', level: 0.6, bpm, durationMs }) as const
  const recording = await runWireScenario(
    {
      name: `audio-${strobe}-${heldMs}-${other}-${strobe}`,
      rig,
      audioLibrary: 'audio-stagekit',
      outputRateHz: 44,
      steps: [
        step(300),
        { ...step(heldMs), ...(other ? { strobe } : {}) },
        step(AUDIO_FRAME_MS, 0),
        { ...step(AUDIO_FRAME_MS), ...(other ? { strobe: other } : {}) },
        step(AUDIO_FRAME_MS, 0),
        { ...step(600), strobe, mark: 'strobe' },
        step(200),
      ],
    },
    mockAppData,
  )
  const start = recording.marks.strobe
  return recording.sends
    .filter((send) => send.ms >= start && send.ms < start + 600)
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

  it.each(STROBES.filter((strobe) => strobe !== 'audio-sk-strobe-medium'))(
    'show audio-sk-strobe-medium strobed for one frame on a beat when %s follows it on a beat',
    async (then) => {
      const cap = capEffectTriggers(2000)
      try {
        const spans = whiteSpans(
          await whiteSends('audio-sk-strobe-medium', AUDIO_FRAME_MS, 300, { then, thenBpm: 120 }),
        )

        expect(cap.count()).toBeLessThan(100)
        expect(spans[0]?.on).toBeLessThan(2 * SEND_MS)
      } finally {
        cap.restore()
      }
    },
  )

  const replacingCases = STROBES.filter((strobe) => strobe !== 'audio-sk-strobe-medium').flatMap(
    (strobe) => [AUDIO_FRAME_MS, 600].map((beforeMs): [string, number] => [strobe, beforeMs]),
  )

  it.each(replacingCases)(
    'flash %s as it flashes alone after it replaces audio-sk-strobe-medium held for %d ms',
    async (strobe, beforeMs) => {
      const cap = capEffectTriggers(2000)
      try {
        const alone = whiteSpans(await whiteSendsAfter(strobe, null, beforeMs))
        const replacing = whiteSpans(
          await whiteSendsAfter(strobe, 'audio-sk-strobe-medium', beforeMs),
        )

        expect(cap.count()).toBeLessThan(200)
        expect(replacing.slice(1)).toEqual(alone.slice(1))
      } finally {
        cap.restore()
      }
    },
  )

  it.each<[string, number, string]>([
    ['audio-sk-strobe-fastest', 400, 'audio-sk-strobe-slow'],
    ['audio-sk-strobe-fastest', 620, 'audio-sk-strobe-medium'],
    ['audio-sk-strobe-fast', 580, 'audio-sk-strobe-slow'],
    ['audio-sk-strobe-medium', 620, 'audio-sk-strobe-fast'],
    ['audio-sk-strobe-slow', 520, 'audio-sk-strobe-fastest'],
  ])(
    'flash %s picked again after %i ms and a frame of %s as it flashes picked afresh',
    async (strobe, heldMs, other) => {
      const cap = capEffectTriggers(2000)
      try {
        const afresh = whiteSpans(await whiteSendsPickedAgain(strobe, heldMs, null))
        const again = whiteSpans(await whiteSendsPickedAgain(strobe, heldMs, other))

        expect(cap.count()).toBeLessThan(200)
        expect(again.length).toBeGreaterThan(1)
        expect(again.slice(1)).toEqual(afresh.slice(1))
      } finally {
        cap.restore()
      }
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

  it.each(STROBES)(
    'show %s strobed for one frame between beats for one full flash on the beat in its stop hold',
    async (strobe) => {
      const spans = whiteSpans(await whiteSends(strobe, AUDIO_FRAME_MS, 300, { between: true }))

      expect(spans).toHaveLength(1)
      expect(spans[0].off - spans[0].on).toBeGreaterThanOrEqual(2 * SEND_MS)
    },
  )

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

  const startLookCases = (['none', 'clearBlack', 'dimBlue'] as const).flatMap((look) =>
    [1, 2, 3, 4].map((frames): [keyof typeof START_LOOKS, number] => [look, frames]),
  )

  it.each(startLookCases)(
    'show the first flash of Strobe Medium with start look %s for two sends when its beat comes %i frames in',
    async (look, frames) => {
      const spans = whiteSpans(
        await whiteSendsBeatAfter('audio-sk-strobe-medium', frames, {
          [STAGE_KIT_AUDIO]: strobeMediumWithStartLook(look),
        }),
      )

      expect(spans.length).toBeGreaterThan(0)
      expect(spans[0].off - spans[0].on).toBeGreaterThanOrEqual(2 * SEND_MS)
    },
  )

  it.each([1, 2, 3, 4])(
    'show a flash that waits from the strobe start for its beat for two sends when the beat comes %i frames in',
    async (frames) => {
      const spans = whiteSpans(
        await whiteSendsBeatAfter('audio-sk-strobe-medium', frames, {
          [STAGE_KIT_AUDIO]: strobeMediumWithStartLook('whiteOnBeat', false),
        }),
      )

      expect(spans).toHaveLength(1)
      expect(spans[0].off - spans[0].on).toBeGreaterThanOrEqual(2 * SEND_MS)
    },
  )

  const stopSweepCases = ['audio-sk-strobe-fast', 'audio-sk-strobe-fastest'].flatMap((strobe) =>
    Array.from({ length: 49 }, (_, i): [string, number] => [strobe, 12 + i]),
  )

  it.each(stopSweepCases)(
    'show each flash of %s its stop lands in for two sends when it stops after %i frames',
    async (strobe, frames) => {
      const strobeMs = frames * AUDIO_FRAME_MS
      const held = whiteSpans(await whiteSends(strobe, strobeMs, 300, { held: true }))
      const spans = whiteSpans(await whiteSends(strobe, strobeMs, 300))

      expect(spans.length).toBeGreaterThan(0)
      for (const span of spans) {
        const whole = held.find(({ on }) => on === span.on)
        expect(whole).toBeDefined()
        if (whole && span.off < whole.off) {
          expect(span.off - span.on).toBeGreaterThanOrEqual(2 * SEND_MS)
        }
      }
    },
  )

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
