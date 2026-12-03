import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { shortestStrobeHalfMs } from '../../../photonics-dmx/controllers/outputPacing'
import type { StrobeState } from '../../../photonics-dmx/cues/types/cueTypes'
import type { WireScenario } from '../../wireCheck/wireScenario'
import { runWireScenario } from '../../wireCheck/runWireScenario'

let mockAppData = ''

jest.mock('electron', () => ({
  app: { getPath: () => mockAppData, isPackaged: false },
}))

jest.setTimeout(60000)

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

/** One send at 44 Hz, and one 10 ms frame of the scenario clock. */
const SEND_MS = 1000 / 44
const FRAME_MS = 10

/** When light A turns white during a held strobe, in ms from the strobe frame. */
async function flashStarts(strobe: StrobeState, bpm: number): Promise<number[]> {
  const recording = await runWireScenario(
    {
      name: `yarg-${strobe}-${bpm}`,
      rig,
      yargLibrary: 'yarg-stagekit',
      outputRateHz: 44,
      steps: [
        { type: 'yarg', cue: 'Verse', bpm, durationMs: 600 },
        { type: 'yarg', cue: 'Verse', bpm, strobe, durationMs: 2000, mark: 'strobe' },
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

function meanPeriod(starts: number[]): number {
  return (starts[starts.length - 1] - starts[0]) / (starts.length - 1)
}

describe('YARG Stage Kit strobes on the wire', () => {
  beforeEach(() => {
    mockAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'yarg-strobe-rate-'))
  })

  afterEach(() => {
    fs.rmSync(mockAppData, { recursive: true, force: true })
  })

  it.each<[StrobeState, number]>([
    ['Strobe_Slow', 16],
    ['Strobe_Medium', 24],
    ['Strobe_Fast', 32],
  ])('flash %s lit for a 1/%i note then dark for one at 60 BPM', async (strobe, noteValue) => {
    const starts = await flashStarts(strobe, 60)

    expect(starts[0]).toBeLessThanOrEqual(SEND_MS)
    expect(Math.abs(meanPeriod(starts) - 8000 / noteValue)).toBeLessThanOrEqual(FRAME_MS)
  })

  it('flashes Strobe_Fastest no faster than the shortest strobe half lit and one dark', async () => {
    const starts = await flashStarts('Strobe_Fastest', 160)
    const periodMs = 2 * shortestStrobeHalfMs(FRAME_MS, 44)

    expect(meanPeriod(starts)).toBeGreaterThanOrEqual(periodMs - FRAME_MS)
    expect(meanPeriod(starts)).toBeLessThanOrEqual(periodMs + FRAME_MS)
  })
})
