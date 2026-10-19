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

const CAP = 2000

const rig: WireScenario['rig'] = {
  strobeType: 'AllCapable',
  templates: [
    { id: 'par', fixture: 'rgb', channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 } },
  ],
  lights: Array.from({ length: 8 }, (_, i) => ({
    id: `L${i}`,
    template: 'par',
    group: i < 4 ? 'front' : 'back',
    address: 1 + i * 4,
  })),
}

/** Plays each yarg-fade cue in turn for its ms, and counts the effect triggers on the way. */
async function play(cues: Array<[string, number]>) {
  const cap = capEffectTriggers(CAP)
  try {
    const recording = await runWireScenario(
      {
        name: `yarg-fade-${cues.map(([cue]) => cue).join('-')}`,
        rig,
        yargLibrary: 'yarg-fade',
        outputRateHz: 44,
        steps: cues.map(([cue, durationMs]) => ({ type: 'yarg', cue, durationMs })),
      },
      mockAppData,
    )
    return { recording, triggers: cap.count() }
  } finally {
    cap.restore()
  }
}

describe('yarg-fade Sweep with a Flare on the wire', () => {
  beforeEach(() => {
    mockAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'yarg-fade-sweep-'))
  })

  afterEach(() => {
    fs.rmSync(mockAppData, { recursive: true, force: true })
  })

  it.each([
    ['Flare_Fast', 'Sweep'],
    ['Sweep', 'Flare_Fast'],
  ])('finish %s for 1230 ms then %s on eight lights', async (first, second) => {
    const { triggers } = await play([
      [first, 1230],
      [second, 1200],
    ])

    expect(triggers).toBeLessThan(100)
  })
})
