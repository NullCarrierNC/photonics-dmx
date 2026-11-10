import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import type { WireScenario } from '../../wireCheck/wireScenario'
import { runWireScenario } from '../../wireCheck/runWireScenario'
import { firstFlashMs } from '../../../photonics-dmx/controllers/outputPacing'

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
  /** The look for the same time as {@link strobe}, with no strobe. */
  steady: (durationMs: number, mark?: string) => WireScenario['steps'][number]
  strobeOff: WireScenario['steps'][number]
  fields?: Partial<WireScenario>
}

/** A YARG strobe over `cue`, ended by a frame carrying `endCue`. */
const yarg = (cue: string, endCue = cue): Source => ({
  label: endCue === cue ? `YARG ${cue}` : `YARG ${cue} ending at ${endCue}`,
  look: { type: 'yarg', cue, durationMs: 300 },
  strobe: (durationMs, mark) => ({ type: 'yarg', cue, strobe: 'Strobe_Fast', durationMs, mark }),
  steady: (durationMs, mark) => ({ type: 'yarg', cue, durationMs, mark }),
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
  steady: (durationMs, mark) => ({ type: 'rb3', stageKit: [], durationMs, mark }),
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
  steady: (durationMs, mark) => ({
    type: 'audio',
    cue: 'audio-sk-cool-auto',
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
 * Each StageKit speed's half period in a run at 44 Hz output, where it is at least two sends. The
 * strobe starts lit, its first half stretched to the first flash, then dark and lit halves
 * alternate.
 */
const STAGEKIT_SPEEDS = [
  { speed: 'slow', halfPeriodMs: 110 },
  { speed: 'medium', halfPeriodMs: 80 },
  { speed: 'fast', halfPeriodMs: 60 },
  { speed: 'fastest', halfPeriodMs: 50 },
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

/** How far apart a wire run's frames are, at its 44 Hz output. */
const FRAME_MS = 1000 / 44

/**
 * U's master and colour channels as the wire holds them each millisecond from `afterMs` past
 * `mark`, in the run of `strobed` and in the run of `steady`.
 */
async function strobeLightInBoth(
  source: Source,
  strobed: WireScenario['steps'],
  steady: WireScenario['steps'],
  mark: string,
  afterMs = 0,
): Promise<number[][][]> {
  const run = (steps: WireScenario['steps']) =>
    runWireScenario({ name: source.label, rig, ...source.fields, steps }, mockAppData)
  const runs = [await run(strobed), await run(steady)]
  const fromMs = Math.floor(runs[0]!.marks[mark]! + afterMs) + 1
  const endMs = Math.min(...runs.map((recording) => recording.endMs))
  return runs.map(({ sends }) => {
    const held: number[][] = []
    for (let ms = fromMs; ms <= endMs; ms++) {
      const last = sends.filter((send) => send.ms <= ms).at(-1)
      held.push([1, 2, 3, 4].map((channel) => last?.buffer[channel] ?? 0))
    }
    return held
  })
}

const DISABLE: WireScenario['steps'][number] = {
  type: 'master',
  strobeOutputEnabled: false,
  mark: 'disabled',
}

describe('Strobes Disabled on a strobe light that is also a front light', () => {
  beforeEach(() => {
    mockAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'strobe-gate-'))
  })

  afterEach(() => {
    fs.rmSync(mockAppData, { recursive: true, force: true })
  })

  it.each(SOURCES)('shows the look through a strobe under $label', async (source) => {
    const [strobed, steady] = await strobeLightInBoth(
      source,
      [DISABLE, source.look, source.strobe(500), source.strobeOff],
      [DISABLE, source.look, source.steady(500), source.strobeOff],
      'disabled',
    )

    expect(strobed).toEqual(steady)
  })

  it.each(SOURCES)(
    'shows the look from the frame after strobes are disabled mid-strobe under $label',
    async (source) => {
      const [strobed, steady] = await strobeLightInBoth(
        source,
        [source.look, source.strobe(250), DISABLE, source.strobe(250), source.strobeOff],
        [source.look, source.steady(250), DISABLE, source.steady(250), source.strobeOff],
        'disabled',
        FRAME_MS,
      )

      expect(strobed).toEqual(steady)
    },
  )

  it.each(SOURCES)(
    'keeps a skipped strobe off once strobes are enabled and runs the next under $label',
    async (source) => {
      const steps: WireScenario['steps'] = [
        DISABLE,
        source.look,
        source.strobe(300),
        { type: 'master', strobeOutputEnabled: true, mark: 'enabled' },
        source.strobe(300),
        { ...source.strobeOff, mark: 'ended' },
        source.strobe(500, 'next'),
        source.strobeOff,
      ]

      const scenario: WireScenario = { name: source.label, rig, ...source.fields, steps }
      const recording = await runWireScenario(scenario, mockAppData)
      const flashes = (fromMs: number, toMs: number): boolean =>
        recording.sends.some(
          (send) => send.ms > fromMs && send.ms < toMs && (send.buffer[2] ?? 0) > 0,
        )

      expect(flashes(recording.marks.enabled!, recording.marks.ended!)).toBe(false)
      expect(flashes(recording.marks.next!, recording.endMs)).toBe(true)
    },
  )
})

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
    'keeps the flash off the strobe light at every strobe off phase under $label',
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
    'keeps the flash off the strobe light once strobes are disabled mid-strobe under $label',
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
    'keeps the flash off the strobe light when an RB3 direct $speed strobe ends just after a flash',
    async ({ speed, halfPeriodMs }) => {
      const source = rb3('direct')
      const secondFlashEndsMs = Math.ceil(
        Math.max(halfPeriodMs, firstFlashMs(10, 44)) + 2 * halfPeriodMs,
      )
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
              durationMs: secondFlashEndsMs + afterMs,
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
