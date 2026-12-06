import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import type { WireScenario } from '../../wireCheck/wireScenario'
import type { WireSend } from '../../../photonics-dmx/sim/wire/WireRun'
import { runWireScenario } from '../../wireCheck/runWireScenario'
import { firstFlashMs } from '../../../photonics-dmx/controllers/outputPacing'

let mockAppData = ''

jest.mock('electron', () => ({
  app: { getPath: () => mockAppData, isPackaged: false },
}))

jest.setTimeout(120000)

/**
 * A and S are front PARs marked "Use as strobe". A has no strobe channel, so its colour shows the
 * flashes a strobe draws. S has one at its address + 4, so it shows how long the strobe slot is
 * held. B and C make up RB3 direct mode's four lights.
 */
const rig: WireScenario['rig'] = {
  strobeType: 'AllCapable',
  templates: [
    { id: 'par', fixture: 'rgb', channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 } },
    {
      id: 'par-strobe',
      fixture: 'rgb',
      channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, strobeChannel: 5 },
    },
  ],
  lights: [
    { id: 'A', template: 'par', group: 'front', address: 1, strobe: true },
    { id: 'S', template: 'par-strobe', group: 'front', address: 5, strobe: true },
    { id: 'B', template: 'par', group: 'front', address: 10 },
    { id: 'C', template: 'par', group: 'front', address: 14 },
  ],
}

const A_COLOUR = [2, 3, 4]
const S_STROBE_CHANNEL = 9
const SEND_MS = 1000 / 44
/** The first flash at 44 Hz output on the scenario's 10 ms clock. */
const FIRST_FLASH_MS = firstFlashMs(10, 44)
const AUDIO_FRAME_MS = 1000 / 60
const YARG_STAGE_KIT = 'cues/yarg/yarg-stagekit.json'
const NODE_DATA = path.join(__dirname, '../../../../resources/defaults/node-data')

/** The Stage Kit library with `strobe`'s lit step waiting on a beat. */
function yargStrobeLitOnBeat(strobe: string): Record<string, unknown> {
  const library = JSON.parse(fs.readFileSync(path.join(NODE_DATA, YARG_STAGE_KIT), 'utf-8'))
  const cue = library.cues.find((entry: { cueType: string }) => entry.cueType === strobe)
  const lit = cue.nodes.actions.find((action: { id: string }) => action.id.endsWith('-lit'))
  lit.timing.waitForCondition = { source: 'literal', value: 'beat' }
  lit.timing.waitForTime = { source: 'literal', value: 0 }
  return { [YARG_STAGE_KIT]: library }
}

const intro = { type: 'yarg', cue: 'Intro', bpm: 120, durationMs: 600 } as const
const flare = (durationMs: number, extra: Partial<Record<'strobe' | 'mark', string>> = {}) =>
  ({ type: 'yarg', cue: 'Flare_Fast', bpm: 0, durationMs, ...extra }) as WireScenario['steps'][0]
const audio = (durationMs: number, extra: Record<string, unknown> = {}) =>
  ({
    type: 'audio',
    cue: 'audio-sk-cool-auto',
    level: 0.6,
    bpm: 0,
    durationMs,
    ...extra,
  }) as WireScenario['steps'][0]
const rb3 = (stageKit: unknown[], durationMs: number, mark?: string) =>
  ({ type: 'rb3', stageKit, durationMs, mark }) as WireScenario['steps'][0]

/** One strobe command from each input, stopped or replaced, and what the wire must show for it. */
interface Row {
  label: string
  fields: Partial<WireScenario>
  steps: WireScenario['steps']
  /** A's first flash after the strobe starts, or with nothing lit, S's strobe channel. */
  shows: 'flash' | 'slot'
}

const ROWS: Row[] = [
  {
    label: 'a YARG strobe pulsed for one frame',
    fields: { yargLibrary: 'yarg-stagekit' },
    steps: [intro, flare(4, { strobe: 'Strobe_Slow', mark: 'strobe' }), flare(500)],
    shows: 'flash',
  },
  {
    label: 'a YARG strobe stopped before the beat it waits on',
    fields: { yargLibrary: 'yarg-stagekit', cueFiles: yargStrobeLitOnBeat('Strobe_Slow') },
    steps: [intro, flare(4, { strobe: 'Strobe_Slow', mark: 'strobe' }), flare(500)],
    shows: 'slot',
  },
  ...[10, 50].map(
    (gapMs): Row => ({
      label: `a YARG strobe whose beat lands ${gapMs} ms after its stop`,
      fields: { yargLibrary: 'yarg-stagekit', cueFiles: yargStrobeLitOnBeat('Strobe_Slow') },
      steps: [
        intro,
        flare(4, { strobe: 'Strobe_Slow', mark: 'strobe' }),
        flare(gapMs),
        { type: 'yarg', cue: 'Flare_Fast', bpm: 200, durationMs: 500 },
      ],
      shows: 'flash',
    }),
  ),
  {
    label: 'a YARG strobe replaced by one that waits on a beat',
    fields: { yargLibrary: 'yarg-stagekit', cueFiles: yargStrobeLitOnBeat('Strobe_Fast') },
    steps: [
      intro,
      flare(30, { strobe: 'Strobe_Slow', mark: 'strobe' }),
      flare(400, { strobe: 'Strobe_Fast' }),
      flare(300),
    ],
    shows: 'flash',
  },
  {
    label: 'an audio strobe stopped between beats',
    fields: { audioLibrary: 'audio-stagekit' },
    steps: [
      audio(300, { bpm: 120 }),
      audio(AUDIO_FRAME_MS, { strobe: 'audio-sk-strobe-medium', mark: 'strobe' }),
      audio(500),
    ],
    shows: 'slot',
  },
  {
    label: 'an audio strobe whose beat lands 50 ms after its stop',
    fields: { audioLibrary: 'audio-stagekit' },
    steps: [
      audio(300, { bpm: 120 }),
      audio(AUDIO_FRAME_MS, { strobe: 'audio-sk-strobe-medium', mark: 'strobe' }),
      audio(50),
      audio(500, { bpm: 120 }),
    ],
    shows: 'flash',
  },
  {
    label: 'an audio strobe replaced by one that lights nothing',
    fields: { audioLibrary: 'audio-stagekit' },
    steps: [
      audio(300, { bpm: 120 }),
      audio(AUDIO_FRAME_MS, { strobe: 'audio-sk-strobe-medium', bpm: 120, mark: 'strobe' }),
      audio(400, { strobe: 'audio-sk-strobe-fast' }),
      audio(300),
    ],
    shows: 'flash',
  },
  ...(['direct', 'cue'] as const).map(
    (rb3Mode): Row => ({
      label: `an RB3 ${rb3Mode} mode strobe pulsed for 10 ms`,
      fields: { rb3Mode },
      steps: [
        rb3([{ atMs: 0, bank: 'blue', leds: 255 }], 300),
        rb3([{ atMs: 0, strobe: 'slow' }], 10, 'strobe'),
        rb3([{ atMs: 0, strobe: 'off' }], 500),
      ],
      shows: 'flash',
    }),
  ),
]

/** How long the first run of sends from `fromMs` that `on` holds for lasted on the wire. */
function firstRunMs(sends: WireSend[], fromMs: number, on: (send: WireSend) => boolean): number {
  const after = sends.filter((send) => send.ms >= fromMs)
  const start = after.findIndex(on)
  if (start < 0) return 0
  const end = after.slice(start).find((send) => !on(send))
  return (end?.ms ?? Infinity) - after[start].ms
}

describe('strobe stop on each input, on the wire', () => {
  beforeEach(() => {
    mockAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'strobe-stop-seam-'))
  })

  afterEach(() => {
    fs.rmSync(mockAppData, { recursive: true, force: true })
  })

  it.each(ROWS)(
    '$label shows for two sends and ends a send after its first flash',
    async ({ label, fields, steps, shows }) => {
      const recording = await runWireScenario(
        { name: label, rig, outputRateHz: 44, ...fields, steps },
        mockAppData,
      )
      const from = recording.marks.strobe
      const shown =
        shows === 'flash'
          ? firstRunMs(recording.sends, from, (send) =>
              A_COLOUR.every((channel) => (send.buffer[channel] ?? 0) > 200),
            )
          : firstRunMs(recording.sends, from, (send) => (send.buffer[S_STROBE_CHANNEL] ?? 0) > 0)
      expect(shown).toBeGreaterThanOrEqual(2 * SEND_MS)
      expect(shown).toBeLessThanOrEqual(FIRST_FLASH_MS + SEND_MS)
    },
  )
})
