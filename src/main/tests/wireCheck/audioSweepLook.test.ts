import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import type { WireScenario } from '../../wireCheck/wireScenario'
import { runWireScenario } from '../../wireCheck/runWireScenario'
import { capEffectTriggers } from '../../../photonics-dmx/tests/helpers/effectTriggerCap'

let mockAppData = ''

jest.mock('electron', () => ({
  app: { getPath: () => mockAppData, isPackaged: false },
}))

jest.setTimeout(60000)

const lights = Array.from(
  { length: 4 },
  (_, i): { id: string; template: string; group: 'front' | 'back'; address: number } => ({
    id: `L${i}`,
    template: 'par',
    group: i % 2 === 0 ? 'front' : 'back',
    address: 1 + i * 4,
  }),
)

const rig: WireScenario['rig'] = {
  strobeType: 'AllCapable',
  templates: [
    { id: 'par', fixture: 'rgb', channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 } },
  ],
  lights,
}

describe('Stage Kit Audio Sweep on four lights', () => {
  beforeEach(() => {
    mockAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'audio-sweep-look-'))
  })

  afterEach(() => {
    fs.rmSync(mockAppData, { recursive: true, force: true })
  })

  it('sweep blue and green across the rig after the yellow pair', async () => {
    const cap = capEffectTriggers(2000)
    try {
      const recording = await runWireScenario(
        {
          name: 'audio-sk-sweep-four-lights',
          rig,
          audioLibrary: 'audio-stagekit',
          outputRateHz: 44,
          steps: [{ type: 'audio', cue: 'audio-sk-sweep', level: 0.6, bpm: 120, durationMs: 6000 }],
        },
        mockAppData,
      )
      const shows = (test: (r: number, g: number, b: number) => boolean): boolean =>
        recording.sends.some((send) =>
          lights.some(({ address }) =>
            test(
              send.buffer[address + 1] ?? 0,
              send.buffer[address + 2] ?? 0,
              send.buffer[address + 3] ?? 0,
            ),
          ),
        )

      expect(cap.count()).toBeLessThan(200)
      expect(shows((r, g, b) => b > 150 && r < 80 && g < 80)).toBe(true)
      expect(shows((r, g, b) => g > 150 && r < 80 && b < 80)).toBe(true)
    } finally {
      cap.restore()
    }
  })
})
