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

/** Four front PARs, as direct mode maps four or eight, the first marked "Use as strobe". */
const rig: WireScenario['rig'] = {
  strobeType: 'AllCapable',
  templates: [
    { id: 'par', fixture: 'rgb', channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 } },
  ],
  lights: [
    { id: 'A', template: 'par', group: 'front', address: 1, strobe: true },
    { id: 'B', template: 'par', group: 'front', address: 5 },
    { id: 'C', template: 'par', group: 'front', address: 9 },
    { id: 'D', template: 'par', group: 'front', address: 13 },
  ],
}

type Speed = 'slow' | 'medium' | 'fast' | 'fastest'

/** When light A turns white, in ms from the strobe command. */
async function flashStarts(rb3Mode: 'cue' | 'direct', strobe: Speed): Promise<number[]> {
  const recording = await runWireScenario(
    {
      name: `${rb3Mode}-${strobe}`,
      rig,
      rb3Mode,
      outputRateHz: 44,
      steps: [
        { type: 'rb3', stageKit: [{ atMs: 0, bank: 'blue', leds: 255 }], durationMs: 300 },
        { type: 'rb3', stageKit: [{ atMs: 0, strobe }], durationMs: 1000, mark: 'strobe' },
      ],
    },
    mockAppData,
  )
  const start = recording.marks.strobe
  const starts: number[] = []
  let white = false
  for (const send of recording.sends) {
    const now = (send.buffer[2] ?? 0) > 200 && (send.buffer[3] ?? 0) > 200
    if (now && !white && send.ms >= start) starts.push(send.ms - start)
    white = now
  }
  return starts
}

describe('RB3 cue mode strobes', () => {
  beforeEach(() => {
    mockAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'rb3-strobe-'))
  })

  afterEach(() => {
    fs.rmSync(mockAppData, { recursive: true, force: true })
  })

  it.each<Speed>(['slow', 'medium', 'fast', 'fastest'])(
    'flash %s on the direct mode timing',
    async (strobe) => {
      const direct = await flashStarts('direct', strobe)
      const cue = await flashStarts('cue', strobe)

      expect(cue).toHaveLength(direct.length)
      cue.forEach((at, i) => expect(Math.abs(at - direct[i])).toBeLessThanOrEqual(10))
    },
  )
})
