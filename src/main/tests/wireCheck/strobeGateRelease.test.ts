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

jest.setTimeout(120000)

/** U is a strobe-enabled front PAR with no strobe channel, beside three plain ones. */
const rig: WireScenario['rig'] = {
  strobeType: 'AllCapable',
  templates: [
    { id: 'par', fixture: 'rgb', channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 } },
  ],
  lights: [
    { id: 'U', template: 'par', group: 'front', address: 1, strobe: true },
    ...[2, 3, 4].map((n) => ({
      id: `N${n}`,
      template: 'par',
      group: 'front' as const,
      address: 4 * n - 3,
    })),
  ],
}

/** Strobe lengths that end the strobe at every phase of its flash. */
const STROBE_LENGTHS_MS = Array.from({ length: 20 }, (_, i) => 500 + i * 7)

/** An input's strobe from a steady look, as steps, and the scenario fields the input needs. */
interface Source {
  label: string
  look: WireScenario['steps'][number]
  strobe: (durationMs: number, mark?: string) => WireScenario['steps'][number]
  strobeOff: WireScenario['steps'][number]
  fields?: Partial<WireScenario>
}

/** A YARG strobe over `cue`, ended by a frame carrying `endCue`. */
const yarg = (cue: string, endCue = cue): Source => ({
  label: endCue === cue ? `YARG ${cue}` : `YARG ${cue} ending at ${endCue}`,
  look: { type: 'yarg', cue, durationMs: 300 },
  strobe: (durationMs, mark) => ({ type: 'yarg', cue, strobe: 'Strobe_Fast', durationMs, mark }),
  strobeOff: { type: 'yarg', cue: endCue, durationMs: 300 },
})

const rb3 = (rb3Mode: 'cue' | 'direct'): Source => ({
  label: `RB3 ${rb3Mode} mode`,
  look: { type: 'rb3', stageKit: [{ atMs: 0, bank: 'blue', leds: 0xff }], durationMs: 300 },
  strobe: (durationMs, mark) => ({
    type: 'rb3',
    stageKit: [{ atMs: 0, strobe: 'fast' }],
    durationMs,
    mark,
  }),
  strobeOff: { type: 'rb3', stageKit: [{ atMs: 0, strobe: 'off' }], durationMs: 300 },
  fields: { rb3Mode },
})

const audio: Source = {
  label: 'audio',
  look: { type: 'audio', cue: 'audio-sk-cool-auto', level: 0.6, bpm: 120, durationMs: 300 },
  strobe: (durationMs, mark) => ({
    type: 'audio',
    cue: 'audio-sk-cool-auto',
    strobe: 'audio-sk-strobe-fast',
    level: 0.6,
    bpm: 120,
    durationMs,
    mark,
  }),
  strobeOff: { type: 'audio', cue: 'audio-sk-cool-auto', level: 0.6, bpm: 120, durationMs: 300 },
  fields: { audioLibrary: 'audio-stagekit' },
}

const SOURCES = [
  yarg('Default'),
  yarg('Score'),
  yarg('Default', 'Score'),
  yarg('Default', 'Blackout_Fast'),
  rb3('cue'),
  rb3('direct'),
  audio,
]

/**
 * Each StageKit speed's half period in a run at 44 Hz output, where it is at least two sends. A
 * flash comes on at odd multiples of it from the strobe's start.
 */
const STAGEKIT_SPEEDS = [
  { speed: 'slow', halfPeriodMs: 200 },
  { speed: 'medium', halfPeriodMs: 100 },
  { speed: 'fast', halfPeriodMs: 50 },
  { speed: 'fastest', halfPeriodMs: 2000 / 44 },
] as const

/** Whether U shows any red after `mark`. None of the looks here has red, and a flash does. */
async function strobeLightShowsAfter(
  source: Source,
  steps: WireScenario['steps'],
  mark: string,
): Promise<boolean> {
  const scenario: WireScenario = { name: source.label, rig, ...source.fields, steps }
  const recording = await runWireScenario(scenario, mockAppData)
  const from = recording.marks[mark]!
  return recording.sends.some((send) => send.ms > from && (send.buffer[2] ?? 0) > 0)
}

describe('Strobes Disabled through the end of a strobe', () => {
  beforeEach(() => {
    mockAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'strobe-gate-'))
  })

  afterEach(() => {
    fs.rmSync(mockAppData, { recursive: true, force: true })
  })

  it.each(SOURCES)('flashes the strobe light under $label with strobes enabled', async (source) => {
    const steps = [source.look, source.strobe(500, 'strobe'), source.strobeOff]

    expect(await strobeLightShowsAfter(source, steps, 'strobe')).toBe(true)
  })

  it.each(SOURCES)(
    'keeps the strobe light dark at every strobe off phase under $label',
    async (source) => {
      const flashed: number[] = []
      for (const strobeMs of STROBE_LENGTHS_MS) {
        const steps: WireScenario['steps'] = [
          { type: 'master', strobeOutputEnabled: false, mark: 'disabled' },
          source.look,
          source.strobe(strobeMs),
          source.strobeOff,
        ]
        if (await strobeLightShowsAfter(source, steps, 'disabled')) flashed.push(strobeMs)
      }

      expect(flashed).toEqual([])
    },
  )

  it.each(SOURCES)(
    'keeps the strobe light dark once strobes are disabled mid-strobe under $label',
    async (source) => {
      const flashed: number[] = []
      for (const strobeMs of STROBE_LENGTHS_MS.slice(0, 10)) {
        const steps: WireScenario['steps'] = [
          source.look,
          source.strobe(250),
          { type: 'master', strobeOutputEnabled: false, mark: 'disabled' },
          source.strobe(strobeMs - 250),
          source.strobeOff,
        ]
        if (await strobeLightShowsAfter(source, steps, 'disabled')) flashed.push(strobeMs)
      }

      expect(flashed).toEqual([])
    },
  )

  it.each(STAGEKIT_SPEEDS)(
    'keeps the strobe light dark when an RB3 direct $speed strobe ends just after a flash',
    async ({ speed, halfPeriodMs }) => {
      const source = rb3('direct')
      const flashOnMs = Math.ceil(3 * halfPeriodMs)
      // Strobe Off alone, and with a colour bank in the same moment.
      const endings: WireScenario['steps'] = [
        source.strobeOff,
        {
          type: 'rb3',
          stageKit: [
            { atMs: 0, strobe: 'off' },
            { atMs: 0, bank: 'blue', leds: 0x0f },
          ],
          durationMs: 300,
        },
      ]
      const flashed: string[] = []
      for (const [ending, strobeOff] of endings.entries()) {
        for (let afterMs = 0; afterMs <= 12; afterMs++) {
          const steps: WireScenario['steps'] = [
            { type: 'master', strobeOutputEnabled: false, mark: 'disabled' },
            source.look,
            {
              type: 'rb3',
              stageKit: [{ atMs: 0, strobe: speed }],
              durationMs: flashOnMs + afterMs,
            },
            strobeOff,
          ]
          if (await strobeLightShowsAfter(source, steps, 'disabled')) {
            flashed.push(`ending ${ending} at +${afterMs} ms`)
          }
        }
      }

      expect(flashed).toEqual([])
    },
  )
})
