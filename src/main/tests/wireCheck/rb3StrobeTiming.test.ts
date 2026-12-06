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

/** Four front PARs, as direct mode maps four or eight, the first marked "Use as strobe". */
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

type Speed = 'slow' | 'medium' | 'fast' | 'fastest'
type Mode = 'cue' | 'direct'
type StrobeCommand = { atMs: number; strobe: Speed | 'off' }
type StageKitCommand =
  | StrobeCommand
  | { atMs: number; bank: 'blue'; leds: number }
  | { atMs: number; disableAll: true }

/** One send at the scenarios' 44 Hz output, as close as two flashes can be told apart. */
const SEND_MS = 1000 / 44
/** One 10 ms frame of the scenario clock. */
const FRAME_MS = 10
const STROBE_WINDOW_MS = 1000

function commandName(command: StageKitCommand): string {
  if ('strobe' in command) return command.strobe
  return 'bank' in command ? command.bank : 'disable-all'
}

/** Light A's white sends from the first strobe command, as ms after it. */
async function whiteSends(
  rb3Mode: Mode,
  commands: StageKitCommand[],
  durationMs: number,
): Promise<{ ms: number; white: boolean }[]> {
  const recording = await runWireScenario(
    {
      name: `${rb3Mode}-${commands.map(commandName).join('-')}`,
      rig,
      rb3Mode,
      outputRateHz: 44,
      steps: [
        { type: 'rb3', stageKit: [{ atMs: 0, bank: 'blue', leds: 255 }], durationMs: 300 },
        { type: 'rb3', stageKit: commands, durationMs, mark: 'strobe' },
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

/** When light A turns white, in ms from the first strobe command. */
async function flashStarts(
  rb3Mode: Mode,
  commands: StrobeCommand[],
  durationMs: number,
): Promise<number[]> {
  const starts: number[] = []
  let white = false
  for (const send of await whiteSends(rb3Mode, commands, durationMs)) {
    if (send.white && !white) starts.push(send.ms)
    white = send.white
  }
  return starts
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

/** How long light A's first flash stays white on the wire, from its first white send. */
function firstFlashOnWire(sends: { ms: number; white: boolean }[]): number {
  const on = sends.find((send) => send.white)
  const off = sends.find((send) => on !== undefined && send.ms > on.ms && !send.white)
  expect(on).toBeDefined()
  expect(off).toBeDefined()
  return off!.ms - on!.ms
}

/**
 * The game pulsing strobes as single flashes, as RB3 sent them in a live song: slow strobes held
 * for 200 ms each and repeated, then fastest and slow back to back.
 */
const PULSES: { strobe: Speed; fromMs: number; toMs: number }[] = [
  { strobe: 'slow', fromMs: 0, toMs: 97 },
  { strobe: 'slow', fromMs: 630, toMs: 830 },
  { strobe: 'slow', fromMs: 1260, toMs: 1460 },
  { strobe: 'slow', fromMs: 1890, toMs: 2090 },
  { strobe: 'slow', fromMs: 2520, toMs: 2724 },
  { strobe: 'slow', fromMs: 3150, toMs: 3350 },
  { strobe: 'fastest', fromMs: 3780, toMs: 3913 },
  { strobe: 'slow', fromMs: 3913, toMs: 4113 },
]

function pulseCommands(): StrobeCommand[] {
  return PULSES.flatMap(({ strobe, fromMs, toMs }, i) => {
    const next = PULSES[i + 1]
    const on: StrobeCommand = { atMs: fromMs, strobe }
    return next?.fromMs === toMs ? [on] : [on, { atMs: toMs, strobe: 'off' }]
  })
}

describe('RB3 cue mode strobes', () => {
  beforeEach(() => {
    mockAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'rb3-strobe-'))
  })

  afterEach(() => {
    fs.rmSync(mockAppData, { recursive: true, force: true })
  })

  it.each<Speed>(['slow', 'medium', 'fast', 'fastest'])(
    'flash %s on the direct mode timing, lit from the command',
    async (strobe) => {
      const command = [{ atMs: 0, strobe }]
      // A flash at the very end of the window can fall either side of it.
      const inWindow = (starts: number[]): number[] =>
        starts.filter((at) => at < STROBE_WINDOW_MS - SEND_MS)
      const direct = inWindow(await flashStarts('direct', command, STROBE_WINDOW_MS))
      const cue = inWindow(await flashStarts('cue', command, STROBE_WINDOW_MS))

      expect(direct[0]).toBeLessThanOrEqual(SEND_MS)
      expect(cue).toHaveLength(direct.length)
      cue.forEach((at, i) => expect(Math.abs(at - direct[i])).toBeLessThanOrEqual(SEND_MS))
    },
  )

  it.each<Mode>(['cue', 'direct'])(
    'flash each strobe the game pulses, a pulse straight after another lit for a full flash, in %s mode',
    async (mode) => {
      const spans = whiteSpans(await whiteSends(mode, pulseCommands(), 4500))

      PULSES.forEach(({ fromMs, toMs }, i) => {
        const windowEnd = toMs + SEND_MS
        if (PULSES[i - 1]?.toMs === fromMs) {
          const litInWindow = Math.max(
            ...spans.map(({ on, off }) => Math.min(off, windowEnd) - Math.max(on, fromMs)),
          )
          expect(litInWindow).toBeGreaterThanOrEqual(2 * SEND_MS)
        } else {
          expect(spans.some(({ on }) => on >= fromMs && on <= windowEnd)).toBe(true)
        }
      })
    },
  )

  it.each<Mode>(['cue', 'direct'])(
    'show a strobe the game pulses for 4 ms for two sends in %s mode',
    async (mode) => {
      const sends = await whiteSends(
        mode,
        [
          { atMs: 0, strobe: 'slow' },
          { atMs: 4, strobe: 'off' },
        ],
        500,
      )
      const on = sends.find((send) => send.white)
      const off = sends.find((send) => on !== undefined && send.ms > on.ms && !send.white)

      expect(on).toBeDefined()
      expect(off).toBeDefined()
      expect(off!.ms - on!.ms).toBeGreaterThanOrEqual(2 * SEND_MS)
    },
  )

  it.each([196, 200, 204])(
    'show one flash for a slow strobe the game pulses for %i ms, alike in cue and direct mode',
    async (pulseMs) => {
      const pulse: StrobeCommand[] = [
        { atMs: 0, strobe: 'slow' },
        { atMs: pulseMs, strobe: 'off' },
      ]
      const cue = whiteSpans(await whiteSends('cue', pulse, 800))
      const direct = whiteSpans(await whiteSends('direct', pulse, 800))

      expect(cue).toHaveLength(1)
      expect(direct).toHaveLength(1)
      expect(Math.abs(cue[0].on - direct[0].on)).toBeLessThanOrEqual(SEND_MS)
      expect(Math.abs(cue[0].off - direct[0].off)).toBeLessThanOrEqual(SEND_MS)
    },
  )

  it('show a fastest strobe the game pulses for 133 ms alike in cue and direct mode', async () => {
    const pulse: StrobeCommand[] = [
      { atMs: 0, strobe: 'fastest' },
      { atMs: 133, strobe: 'off' },
    ]
    const cue = whiteSpans(await whiteSends('cue', pulse, 800))
    const direct = whiteSpans(await whiteSends('direct', pulse, 800))

    expect(cue).toHaveLength(direct.length)
    cue.forEach((span, i) => {
      expect(Math.abs(span.on - direct[i].on)).toBeLessThanOrEqual(SEND_MS)
      expect(Math.abs(span.off - direct[i].off)).toBeLessThanOrEqual(SEND_MS)
    })
  })

  it.each<Mode>(['cue', 'direct'])(
    'show two flashes of a fastest strobe the game pulses for 167 ms, the first lasting one half, in %s mode',
    async (mode) => {
      const spans = whiteSpans(
        await whiteSends(
          mode,
          [
            { atMs: 0, strobe: 'fastest' },
            { atMs: 167, strobe: 'off' },
          ],
          800,
        ),
      )

      expect(spans).toHaveLength(2)
      expect(spans[0].off - spans[0].on).toBeLessThanOrEqual(50 + FRAME_MS)
      expect(spans[1].off - spans[1].on).toBeGreaterThanOrEqual(2 * SEND_MS - FRAME_MS)
    },
  )

  const stopCases = (['cue', 'direct'] as const).flatMap((mode) =>
    (['slow', 'medium', 'fast', 'fastest'] as const).flatMap((strobe) =>
      [160, 210, 260, 330, 450].map((strobeMs): [Speed, number, Mode] => [strobe, strobeMs, mode]),
    ),
  )

  it.each(stopCases)(
    'show every flash of a %s strobe held for %i ms for two sends in %s mode',
    async (strobe, strobeMs, mode) => {
      const commands: StrobeCommand[] = [
        { atMs: 0, strobe },
        { atMs: strobeMs, strobe: 'off' },
      ]
      // Sends on the 10 ms clock fall up to a frame apart from the 44 Hz grid.
      for (const { on, off } of whiteSpans(await whiteSends(mode, commands, strobeMs + 500))) {
        expect(off - on).toBeGreaterThanOrEqual(2 * SEND_MS - FRAME_MS)
      }
    },
  )

  const pulsedCases = (['cue', 'direct'] as const).flatMap((mode) =>
    (['medium', 'fast', 'fastest'] as const).map((strobe): [Speed, Mode] => [strobe, mode]),
  )

  it.each(pulsedCases)(
    'show a %s strobe the game pulses for 4 ms for two sends in %s mode',
    async (strobe, mode) => {
      const sends = await whiteSends(
        mode,
        [
          { atMs: 0, strobe },
          { atMs: 4, strobe: 'off' },
        ],
        500,
      )

      expect(firstFlashOnWire(sends)).toBeGreaterThanOrEqual(2 * SEND_MS)
    },
  )

  const disableAllCases = (['cue', 'direct'] as const).flatMap((mode) =>
    (['slow', 'fast'] as const).flatMap((strobe) =>
      [4, 10].map((gapMs): [Speed, number, Mode] => [strobe, gapMs, mode]),
    ),
  )

  it.each(disableAllCases)(
    'show one flash of a %s strobe ended by DisableAll %i ms in, for two sends, in %s mode',
    async (strobe, gapMs, mode) => {
      // Several slow periods, so a strobe left running lights again inside the window.
      const sends = await whiteSends(
        mode,
        [
          { atMs: 0, strobe },
          { atMs: gapMs, disableAll: true },
        ],
        800,
      )

      expect(firstFlashOnWire(sends)).toBeGreaterThanOrEqual(2 * SEND_MS)
      expect(whiteSpans(sends).slice(1)).toEqual([])
    },
  )

  const busyCases = (['cue', 'direct'] as const).flatMap((mode) =>
    (['slow', 'medium', 'fast', 'fastest'] as const).flatMap((strobe) =>
      [10, 20, 30].map((bankLeadMs): [Speed, Mode, number] => [strobe, mode, bankLeadMs]),
    ),
  )

  it.each(busyCases)(
    'show a %s strobe pulsed for 4 ms for two sends in %s mode, %i ms after an LED bank change',
    async (strobe, mode, bankLeadMs) => {
      const sends = await whiteSends(
        mode,
        [
          { atMs: 0, bank: 'blue', leds: 0x01 },
          { atMs: bankLeadMs, strobe },
          { atMs: bankLeadMs + 4, strobe: 'off' },
        ],
        500,
      )

      expect(firstFlashOnWire(sends)).toBeGreaterThanOrEqual(2 * SEND_MS)
    },
  )
})
