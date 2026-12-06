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

/** H is a front PAR marked "Use as strobe", with its hardware strobe channel at 5. */
const rig: WireScenario['rig'] = {
  strobeType: 'AllCapable',
  templates: [
    {
      id: 'par-strobe',
      fixture: 'rgb',
      channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, strobeChannel: 5 },
    },
  ],
  lights: [{ id: 'H', template: 'par-strobe', group: 'front', address: 1, strobe: true }],
}

describe('Stage Kit Audio strobes on a hardware strobe channel', () => {
  beforeEach(() => {
    mockAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'audio-strobe-speed-'))
  })

  afterEach(() => {
    fs.rmSync(mockAppData, { recursive: true, force: true })
  })

  it.each([
    ['audio-sk-strobe-slow', 64],
    ['audio-sk-strobe-medium', 128],
    ['audio-sk-strobe-fast', 192],
    ['audio-sk-strobe-fastest', 255],
  ])('%s writes its own speed to the channel', async (strobe, speed) => {
    const look = { type: 'audio', cue: 'audio-sk-cool-auto', level: 0.6, bpm: 120 } as const
    const recording = await runWireScenario(
      {
        name: strobe,
        rig,
        audioLibrary: 'audio-stagekit',
        steps: [
          { ...look, durationMs: 300 },
          { ...look, strobe, durationMs: 500, mark: 'strobe' },
        ],
      },
      mockAppData,
    )
    const from = recording.marks.strobe!
    const written = new Set(
      recording.sends.filter((send) => send.ms >= from).map((send) => send.buffer[5]),
    )

    expect([...written]).toEqual([speed])
  })
})
