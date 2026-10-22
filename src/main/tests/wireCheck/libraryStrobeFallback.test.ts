import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import type { WireScenario } from '../../wireCheck/wireScenario'
import type { WireSend } from '../../../photonics-dmx/sim/wire/WireRun'
import { runWireScenario } from '../../wireCheck/runWireScenario'

let mockAppData = ''

jest.mock('electron', () => ({
  app: { getPath: () => mockAppData, isPackaged: false },
}))

jest.setTimeout(60000)

const STROBE_ADDRESS = 17

const rig: WireScenario['rig'] = {
  strobeType: 'Dedicated',
  templates: [
    { id: 'par', fixture: 'rgb', channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 } },
  ],
  lights: [
    { id: 'F1', template: 'par', group: 'front', address: 1 },
    { id: 'F2', template: 'par', group: 'front', address: 5 },
    { id: 'K1', template: 'par', group: 'back', address: 9 },
    { id: 'K2', template: 'par', group: 'back', address: 13 },
    { id: 'S', template: 'par', group: 'strobe', address: STROBE_ADDRESS },
  ],
}

/** The strobe light's dark-to-white edges, from the state held on the wire every 5 ms. */
function strobeFlashes(sends: WireSend[], fromMs: number, untilMs: number): number {
  let held: Readonly<Record<number, number>> = {}
  let next = 0
  let wasWhite = false
  let flashes = 0
  for (let ms = fromMs; ms < untilMs; ms += 5) {
    while (next < sends.length && sends[next].ms <= ms) {
      held = sends[next].buffer
      next++
    }
    const white = [1, 2, 3].every((offset) => (held[STROBE_ADDRESS + offset] ?? 0) === 255)
    if (white && !wasWhite) flashes++
    wasWhite = white
  }
  return flashes
}

async function flashesUnderStrobe(
  input: Pick<WireScenario, 'yargLibrary' | 'rb3Library'>,
  steps: WireScenario['steps'],
): Promise<number> {
  const recording = await runWireScenario(
    { name: 'library-strobe-fallback', rig, outputRateHz: 44, ...input, steps },
    mockAppData,
  )
  return strobeFlashes(recording.sends, recording.marks.on + 40, recording.marks.end)
}

describe('a held library with no strobe cues', () => {
  beforeEach(() => {
    mockAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'library-strobe-fallback-'))
  })

  afterEach(() => {
    fs.rmSync(mockAppData, { recursive: true, force: true })
  })

  it("flashes the default library's Strobe_Fast over a yarg-fade look", async () => {
    const flashes = await flashesUnderStrobe({ yargLibrary: 'yarg-fade' }, [
      { type: 'yarg', cue: 'Stomp', bpm: 120, durationMs: 800 },
      { type: 'yarg', cue: 'Stomp', bpm: 120, strobe: 'Strobe_Fast', durationMs: 1000, mark: 'on' },
      { type: 'yarg', cue: 'Stomp', bpm: 120, durationMs: 600, mark: 'end' },
    ])

    expect(flashes).toBeGreaterThanOrEqual(3)
  })

  it("flashes the default library's fast strobe over an rb3-mirror look", async () => {
    const flashes = await flashesUnderStrobe({ rb3Library: 'rb3-mirror' }, [
      {
        type: 'rb3',
        stageKit: [
          { atMs: 0, bank: 'green', leds: 0xff },
          { atMs: 0, bank: 'yellow', leds: 0x0f },
        ],
        durationMs: 800,
      },
      { type: 'rb3', stageKit: [{ atMs: 0, strobe: 'fast' }], durationMs: 1000, mark: 'on' },
      { type: 'rb3', stageKit: [{ atMs: 0, strobe: 'off' }], durationMs: 600, mark: 'end' },
    ])

    expect(flashes).toBeGreaterThanOrEqual(3)
  })
})
