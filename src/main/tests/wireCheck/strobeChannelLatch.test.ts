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

/** A is a front PAR marked "Use as strobe", with its hardware strobe channel at 5. */
const rig: WireScenario['rig'] = {
  strobeType: 'AllCapable',
  templates: [
    {
      id: 'par-strobe',
      fixture: 'rgb',
      channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, strobeChannel: 5 },
    },
  ],
  lights: [{ id: 'A', template: 'par-strobe', group: 'front', address: 1, strobe: true }],
}

type Step = WireScenario['steps'][number]

const WHITE = [255, 255, 255, 255]
/** One send at the scenarios' 44 Hz output. */
const SEND_MS = 1000 / 44

/**
 * Light A's dimmer, red, green and blue as the wire holds them, by ms after the strobe starts.
 * The wire sends a frame only when it changes.
 */
async function heldFromStrobe(
  library: Pick<WireScenario, 'yargLibrary' | 'audioLibrary'>,
  look: Step,
  strobe: Step,
): Promise<(ms: number) => number[] | undefined> {
  const recording = await runWireScenario(
    {
      name: 'strobe-channel-latch',
      rig,
      ...library,
      outputRateHz: 44,
      steps: [look, strobe],
    },
    mockAppData,
  )
  const from = recording.marks.strobe!
  return (ms) =>
    recording.sends
      .filter((send) => send.ms <= from + ms)
      .map((send) => [1, 2, 3, 4].map((channel) => send.buffer[channel] ?? 0))
      .at(-1)
}

describe('A hardware-strobing light over a dimmed look', () => {
  beforeEach(() => {
    mockAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'strobe-channel-latch-'))
  })

  afterEach(() => {
    fs.rmSync(mockAppData, { recursive: true, force: true })
  })

  it('latches full white within two sends of a YARG strobe over Cool Automatic', async () => {
    const look = { type: 'yarg', cue: 'Cool_Automatic', bpm: 120 } as const
    const heldAt = await heldFromStrobe(
      { yargLibrary: 'yarg-stagekit' },
      { ...look, durationMs: 800 },
      { ...look, strobe: 'Strobe_Fast', durationMs: 500, mark: 'strobe' },
    )

    expect(heldAt(2 * SEND_MS)).toEqual(WHITE)
    expect(heldAt(450)).toEqual(WHITE)
  })

  it('latches full white within two sends of an audio strobe over Cool Automatic', async () => {
    const look = { type: 'audio', cue: 'audio-sk-cool-auto', level: 0.6, bpm: 120 } as const
    const heldAt = await heldFromStrobe(
      { audioLibrary: 'audio-stagekit' },
      { ...look, durationMs: 800 },
      { ...look, strobe: 'audio-sk-strobe-fast', durationMs: 500, mark: 'strobe' },
    )

    expect(heldAt(2 * SEND_MS)).toEqual(WHITE)
    expect(heldAt(450)).toEqual(WHITE)
  })
})
