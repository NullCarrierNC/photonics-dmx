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

const LIGHTS = 12
const CHANNELS = LIGHTS * 4

const rig: WireScenario['rig'] = {
  strobeType: 'None',
  templates: [
    { id: 'par', fixture: 'rgb', channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 } },
  ],
  lights: Array.from({ length: LIGHTS }, (_, i) => ({
    id: `L${i}`,
    template: 'par',
    group: i < 8 ? 'front' : 'back',
    address: 1 + i * 4,
  })),
}

const cases = ['Warm_Manual', 'Cool_Manual', 'Warm_Automatic', 'Cool_Automatic'].flatMap((cue) =>
  [1500, 1730, 2010, 2290].map((leadMs): [string, number] => [cue, leadMs]),
)

describe('a chart Blackout_Slow over the Stage Kit looks', () => {
  beforeEach(() => {
    mockAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'blackout-slow-fade-'))
  })

  afterEach(() => {
    fs.rmSync(mockAppData, { recursive: true, force: true })
  })

  it.each(cases)('dims %s from the look it shows after %i ms', async (cue, leadMs) => {
    const recording = await runWireScenario(
      {
        name: `blackout-slow-${cue}-${leadMs}`,
        rig,
        yargLibrary: 'yarg-stagekit',
        outputRateHz: 44,
        steps: [
          { type: 'yarg', cue, bpm: 120, durationMs: leadMs },
          { type: 'yarg', cue: 'Blackout_Slow', bpm: 120, durationMs: 700, mark: 'blackout' },
        ],
      },
      mockAppData,
    )

    // The last send up to the mark shows the look the blackout takes over, then every send dims.
    const at = recording.marks.blackout
    const shown = recording.sends.filter((send) => send.ms <= at).pop()
    const fade = recording.sends.filter((send) => send.ms > at)
    expect(shown).toBeDefined()
    if (!shown) return
    expect(Object.values(shown.buffer).some((value) => value > 0)).toBe(true)

    const rises: string[] = []
    let previous = shown
    for (const send of fade) {
      for (let channel = 1; channel <= CHANNELS; channel++) {
        const from = previous.buffer[channel] ?? 0
        const to = send.buffer[channel] ?? 0
        if (to > from) rises.push(`ch${channel} ${from}->${to} at +${Math.round(send.ms - at)} ms`)
      }
      previous = send
    }
    expect(rises).toEqual([])
    expect(Object.values(fade[fade.length - 1].buffer).every((value) => value === 0)).toBe(true)
  })
})
