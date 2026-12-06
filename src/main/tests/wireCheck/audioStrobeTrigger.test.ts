import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import type { WireScenario } from '../../wireCheck/wireScenario'
import { runWireScenario } from '../../wireCheck/runWireScenario'
import type { AudioLevel } from '../../../photonics-dmx/sim/wire/playStep'
import { audioStrobePeriodMs } from '../../../photonics-dmx/cues/types/audioCueTypes'

let mockAppData = ''

jest.mock('electron', () => ({
  app: { getPath: () => mockAppData, isPackaged: false },
}))

jest.setTimeout(60000)

/** A is a PAR marked "Use as strobe", S a strobe light with its hardware strobe channel at 13. */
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
    { id: 'B', template: 'par', group: 'front', address: 5 },
    { id: 'S', template: 'par-strobe', group: 'front', address: 9, strobe: true },
  ],
}

const STROBE_CHANNEL = 13

/** One send at the scenarios' 44 Hz output, as close as two flashes can be told apart. */
const SEND_MS = 1000 / 44

const STROBES = [
  'audio-sk-strobe-slow',
  'audio-sk-strobe-medium',
  'audio-sk-strobe-fast',
  'audio-sk-strobe-fastest',
]

/** Energy just over the trigger and just under its release, one level per 60 Hz audio frame. */
const GATES: Record<string, number[]> = {
  '15 Hz': [0.84, 0.84, 0.7, 0.7],
  '20 Hz': [0.84, 0.84, 0.7],
  '24 Hz': [0.84, 0.84, 0.7, 0.84, 0.7],
}

type ScenarioStep = WireScenario['steps'][number]

const STAGE_KIT_AUDIO = 'cues/audio/audio-stagekit.json'

/** Stage Kit Audio with `strobe` as its only strobe, so every roll picks that speed. */
function onlyStrobe(strobe: string): Record<string, unknown> {
  const library = JSON.parse(
    fs.readFileSync(
      path.join(__dirname, '../../../../resources/defaults/node-data', STAGE_KIT_AUDIO),
      'utf-8',
    ),
  )
  library.cues = library.cues.filter(
    (cue: { style?: string; cueTypeId: string }) =>
      cue.style !== 'strobe' || cue.cueTypeId === strobe,
  )
  return library
}

/** The cool look at `level`, with beats as often as the beat detector raises them. */
const coolLook = (durationMs: number, level: AudioLevel): ScenarioStep => ({
  type: 'audio',
  cue: 'audio-sk-cool-auto',
  level,
  bpm: 600,
  durationMs,
})

/**
 * Runs `steps` with `strobe` as the only strobe. Returns when light A's white flashes started and
 * how many times the strobe light's hardware channel switched on, from the step marked `loud`.
 */
async function strobeRun(
  strobe: string,
  name: string,
  steps: ScenarioStep[],
): Promise<{ flashes: number[]; strobeStarts: number }> {
  const recording = await runWireScenario(
    {
      name: `audio-trigger-${strobe}-${name}`,
      rig,
      audioLibrary: 'audio-stagekit',
      audioTrigger: true,
      outputRateHz: 44,
      cueFiles: { [STAGE_KIT_AUDIO]: onlyStrobe(strobe) },
      steps,
    },
    mockAppData,
  )
  const start = recording.marks.loud
  const flashes: number[] = []
  let strobeStarts = 0
  let wasWhite = false
  let wasStrobing = false
  for (const send of recording.sends) {
    const white = [2, 3, 4].every((channel) => (send.buffer[channel] ?? 0) > 200)
    const strobing = (send.buffer[STROBE_CHANNEL] ?? 0) > 0
    if (send.ms >= start) {
      if (white && !wasWhite) flashes.push(send.ms - start)
      if (strobing && !wasStrobing) strobeStarts++
    }
    wasWhite = white
    wasStrobing = strobing
  }
  return { flashes, strobeStarts }
}

/** A quiet look, then 3 s at `level`, then quiet again. */
async function loudPassage(
  strobe: string,
  level: AudioLevel,
): Promise<{ flashes: number[]; strobeStarts: number }> {
  return strobeRun(strobe, JSON.stringify(level), [
    coolLook(500, 0.5),
    { ...coolLook(3000, level), mark: 'loud' },
    coolLook(600, 0.5),
  ])
}

const intervals = (flashes: number[]): number[] => flashes.slice(1).map((ms, i) => ms - flashes[i])

describe('the audio strobe trigger', () => {
  beforeEach(() => {
    mockAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'audio-strobe-trigger-'))
  })

  afterEach(() => {
    fs.rmSync(mockAppData, { recursive: true, force: true })
  })

  it.each(STROBES)('holds one %s strobe through a sustained loud passage', async (strobe) => {
    const { flashes, strobeStarts } = await loudPassage(strobe, 0.9)

    expect(strobeStarts).toBe(1)
    expect(flashes.length).toBeGreaterThan(3)
  })

  it.each(STROBES)(
    'flashes %s no faster through a passage gated near the threshold than a sustained one',
    async (strobe) => {
      const sustained = await loudPassage(strobe, 0.9)
      const shortest = Math.min(...intervals(sustained.flashes))
      const faster: string[] = []

      for (const [gate, level] of Object.entries(GATES)) {
        const gated = Math.min(...intervals((await loudPassage(strobe, level)).flashes))
        if (gated < shortest - SEND_MS) faster.push(`${gate}: ${gated} ms against ${shortest} ms`)
      }

      expect(faster).toEqual([])
    },
  )

  it.each(['audio-sk-strobe-slow', 'audio-sk-strobe-medium'])(
    'flashes %s no faster across a quiet of one period between two loud passages than a sustained one',
    async (strobe) => {
      const periodMs = audioStrobePeriodMs(strobe)
      const shortest = Math.min(...intervals((await loudPassage(strobe, 0.9)).flashes))
      // The first passage ends half a period after a flash, the strobe flashes once more in the
      // quiet, and the quiet lasts until its release ends it.
      const { flashes } = await strobeRun(strobe, 'quiet-one-period', [
        coolLook(500, 0.5),
        { ...coolLook(2.5 * periodMs, 0.9), mark: 'loud' },
        coolLook(periodMs + 2 * (1000 / 60), 0.5),
        coolLook(2 * periodMs + 500, 0.9),
      ])

      expect(intervals(flashes).filter((ms) => ms < shortest - SEND_MS)).toEqual([])
    },
  )
})
