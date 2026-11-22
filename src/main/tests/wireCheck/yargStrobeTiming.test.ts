import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { shortestStrobeHalfMs } from '../../../photonics-dmx/controllers/outputPacing'
import type { StrobeState } from '../../../photonics-dmx/cues/types/cueTypes'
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
    { id: 'C', template: 'par', group: 'front', address: 9 },
    { id: 'D', template: 'par', group: 'front', address: 13 },
  ],
}

/** One send at the scenarios' 44 Hz output, as close as two flashes can be told apart. */
const SEND_MS = 1000 / 44
/** One 10 ms frame of the scenario clock. */
const FRAME_MS = 10
/** A tempo where Fast and Fastest halves are shorter than the shortest strobe half. */
const BPM = 200

const STROBES: StrobeState[] = ['Strobe_Slow', 'Strobe_Medium', 'Strobe_Fast', 'Strobe_Fastest']

/**
 * Light A's white sends from the strobe frame, as ms after it. The look changes from green to blue
 * `leadMs` before the strobe, so a send can land just before it, and the strobe is held for
 * `strobeMs` before the game turns it off.
 */
async function whiteSends(
  strobe: StrobeState,
  strobeMs: number,
  leadMs: number,
  cueFiles?: WireScenario['cueFiles'],
): Promise<{ ms: number; white: boolean; level: number }[]> {
  const recording = await runWireScenario(
    {
      name: `yarg-${strobe}-${strobeMs}-${leadMs}`,
      rig,
      yargLibrary: 'yarg-stagekit',
      outputRateHz: 44,
      cueFiles,
      steps: [
        { type: 'yarg', cue: 'Intro', bpm: BPM, durationMs: 600 },
        ...(leadMs > 0
          ? [{ type: 'yarg' as const, cue: 'Flare_Fast', bpm: BPM, durationMs: leadMs }]
          : []),
        {
          type: 'yarg',
          cue: 'Flare_Fast',
          bpm: BPM,
          strobe,
          durationMs: strobeMs,
          mark: 'strobe',
        },
        { type: 'yarg', cue: 'Flare_Fast', bpm: BPM, durationMs: 500 },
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
      level: Math.min(...[2, 3, 4].map((channel) => send.buffer[channel] ?? 0)),
    }))
}

const STAGE_KIT = 'cues/yarg/yarg-stagekit.json'

/** Stage Kit with Strobe Slow's lit step waiting on `condition`, for `delayMs` on a delay. */
function strobeSlowLitAfter(condition: string, delayMs = 0): Record<string, unknown> {
  const library = JSON.parse(
    fs.readFileSync(
      path.join(__dirname, '../../../../resources/defaults/node-data', STAGE_KIT),
      'utf-8',
    ),
  )
  const strobe = library.cues.find((cue: { cueType: string }) => cue.cueType === 'Strobe_Slow')
  const lit = strobe.nodes.actions.find((action: { id: string }) => action.id.endsWith('-lit'))
  lit.timing.waitForCondition = { source: 'literal', value: condition }
  lit.timing.waitForTime = { source: 'literal', value: delayMs }
  return library
}

/**
 * Stage Kit with `strobe`'s lit step fading in over `fadeMs`. With `beatTwin`, a copy of the lit
 * step on another layer, with no fade, waits on a beat beside it.
 */
function strobeLitFadingIn(
  strobe: StrobeState,
  fadeMs: number,
  beatTwin = false,
): Record<string, unknown> {
  const library = JSON.parse(
    fs.readFileSync(
      path.join(__dirname, '../../../../resources/defaults/node-data', STAGE_KIT),
      'utf-8',
    ),
  )
  const cue = library.cues.find((entry: { cueType: string }) => entry.cueType === strobe)
  const lit = cue.nodes.actions.find((action: { id: string }) => action.id.endsWith('-lit'))
  lit.timing.duration = { source: 'literal', value: fadeMs }
  if (beatTwin) {
    const twin = structuredClone(lit)
    twin.id = `${lit.id}-on-beat`
    twin.layer = { source: 'literal', value: 253 }
    twin.timing.duration = { source: 'literal', value: 0 }
    twin.timing.waitForCondition = { source: 'literal', value: 'beat' }
    cue.nodes.actions.push(twin)
    const into = cue.connections.find((link: { to: string }) => link.to === lit.id)
    cue.connections.push({ from: into.from, to: twin.id })
  }
  return library
}

/** How long light A's first flash stays white on the wire, from its first white send. */
function firstFlashOnWire(sends: { ms: number; white: boolean }[]): number {
  const on = sends.find((send) => send.white)
  const off = sends.find((send) => on !== undefined && send.ms > on.ms && !send.white)
  expect(on).toBeDefined()
  expect(off).toBeDefined()
  return off!.ms - on!.ms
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

describe('YARG Stage Kit strobe first flash', () => {
  beforeEach(() => {
    mockAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'yarg-strobe-timing-'))
  })

  afterEach(() => {
    fs.rmSync(mockAppData, { recursive: true, force: true })
  })

  it.each(STROBES)('show %s pulsed for 4 ms for two sends', async (strobe) => {
    expect(firstFlashOnWire(await whiteSends(strobe, 4, 0))).toBeGreaterThanOrEqual(2 * SEND_MS)
  })

  it.each([40, 60])(
    'show a strobe whose flash waits %i ms, pulsed for 4 ms, for two sends',
    async (delayMs) => {
      const sends = await whiteSends('Strobe_Slow', 4, 0, {
        [STAGE_KIT]: strobeSlowLitAfter('delay', delayMs),
      })

      expect(firstFlashOnWire(sends)).toBeGreaterThanOrEqual(2 * SEND_MS)
    },
  )

  it('light a strobe whose flash fades in for 200 ms, pulsed for 4 ms, to full white', async () => {
    const sends = await whiteSends('Strobe_Fast', 4, 0, {
      [STAGE_KIT]: strobeLitFadingIn('Strobe_Fast', 200),
    })

    expect(Math.max(...sends.map((send) => send.level))).toBe(255)
  })

  it('light a fading flash to full white beside a lit step that waits on a beat', async () => {
    const sends = await whiteSends('Strobe_Fast', 4, 0, {
      [STAGE_KIT]: strobeLitFadingIn('Strobe_Fast', 200, true),
    })

    expect(Math.max(...sends.map((send) => send.level))).toBe(255)
  })

  const busyCases = STROBES.flatMap((strobe) =>
    [4, 500].flatMap((strobeMs) =>
      [10, 20, 30].map((leadMs): [StrobeState, number, number] => [strobe, strobeMs, leadMs]),
    ),
  )

  it.each(busyCases)(
    'show %s held for %i ms for two sends, %i ms after a look change',
    async (strobe, strobeMs, leadMs) => {
      const sends = await whiteSends(strobe, strobeMs, leadMs)

      expect(firstFlashOnWire(sends)).toBeGreaterThanOrEqual(2 * SEND_MS)
    },
  )

  const stopCases = STROBES.flatMap((strobe) =>
    [120, 160, 200, 240, 280, 320, 360, 400].map((strobeMs): [StrobeState, number] => [
      strobe,
      strobeMs,
    ]),
  )

  it.each(stopCases)(
    'show the first flash of %s held for %i ms for two sends and each later one for one',
    async (strobe, ms) => {
      const spans = whiteSpans(await whiteSends(strobe, ms, 0))
      // Sends on the 10 ms clock fall up to a frame apart from the 44 Hz grid.
      expect(spans[0].off - spans[0].on).toBeGreaterThanOrEqual(2 * SEND_MS - FRAME_MS)
      spans.slice(1).forEach(({ on, off }, i) => {
        expect(off - on).toBeGreaterThanOrEqual(SEND_MS - FRAME_MS)
        expect(on - spans[i].off).toBeGreaterThanOrEqual(SEND_MS - FRAME_MS)
      })
    },
  )

  it.each<StrobeState>(['Strobe_Fast', 'Strobe_Fastest'])(
    'flash %s for the shortest strobe half after the first',
    async (strobe) => {
      const spans = whiteSpans(await whiteSends(strobe, 500, 0)).filter(({ on }) => on < 400)

      expect(spans.length).toBeGreaterThan(2)
      for (const { on, off } of spans.slice(1)) {
        expect(off - on).toBeLessThanOrEqual(shortestStrobeHalfMs(FRAME_MS, 44) + FRAME_MS)
      }
    },
  )
})
