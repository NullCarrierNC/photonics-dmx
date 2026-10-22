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

jest.setTimeout(120000)

const templates: NonNullable<WireScenario['rig']>['templates'] = [
  {
    id: 'par-strobe',
    fixture: 'rgb',
    channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, strobeChannel: 5 },
  },
  { id: 'par', fixture: 'rgb', channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 } },
]

/** H and A are front PARs marked "Use as strobe", H with a hardware strobe channel. */
const enabledLights: WireScenario['rig'] = {
  strobeType: 'AllCapable',
  templates,
  lights: [
    { id: 'H', template: 'par-strobe', group: 'front', address: 1, strobe: true },
    { id: 'A', template: 'par', group: 'front', address: 11, strobe: true },
    { id: 'B', template: 'par', group: 'front', address: 21 },
    { id: 'K', template: 'par', group: 'back', address: 31 },
  ],
}

/** S sits in the strobe row with a hardware strobe channel. */
const dedicated: WireScenario['rig'] = {
  strobeType: 'Dedicated',
  templates,
  lights: [
    { id: 'S', template: 'par-strobe', group: 'strobe', address: 1 },
    { id: 'F', template: 'par', group: 'front', address: 11 },
    { id: 'K', template: 'par', group: 'back', address: 21 },
  ],
}

const STROBE_BYTE = 5
const BEATS_IN_STROBE = 4

const BEAT_FLASHES = [
  {
    name: 'Beat Strobe',
    library: 'audio-70s-light-organs',
    look: 'audio-70s-three-band',
    strobe: 'audio-70s-beat-strobe',
  },
  {
    name: 'Arena Flash',
    library: 'audio-rock',
    look: 'audio-rock-power-chord',
    strobe: 'audio-rock-arena-flash',
  },
]

async function play(
  rig: WireScenario['rig'],
  library: string,
  look: string,
  strobe: string,
): Promise<{ sends: WireSend[]; from: number; to: number }> {
  const frame = { type: 'audio', cue: look, level: 0.6, bpm: 120 } as const
  const recording = await runWireScenario(
    {
      name: `${strobe}-${rig?.strobeType}`,
      rig,
      audioLibrary: library,
      outputRateHz: 44,
      steps: [
        { ...frame, durationMs: 500 },
        { ...frame, strobe, durationMs: 2000, mark: 'strobe' },
        { ...frame, durationMs: 700, mark: 'off' },
      ],
    },
    mockAppData,
  )
  return { sends: recording.sends, from: recording.marks.strobe, to: recording.marks.off }
}

/** How many times the light at `address` turns white between two times. */
function flashes(sends: WireSend[], address: number, fromMs: number, toMs: number): number {
  let count = 0
  let wasWhite = false
  for (const send of sends.filter((s) => s.ms >= fromMs && s.ms < toMs)) {
    const white = [0, 1, 2, 3].every((offset) => (send.buffer[address + offset] ?? 0) > 200)
    if (white && !wasWhite) count++
    wasWhite = white
  }
  return count
}

function strobeBytes(sends: WireSend[], fromMs: number): number[] {
  return sends.filter((s) => s.ms >= fromMs).map((s) => s.buffer[STROBE_BYTE] ?? 0)
}

describe('an audio beat flash on a light with a hardware strobe channel', () => {
  beforeEach(() => {
    mockAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'beat-flash-strobe-channel-'))
  })

  afterEach(() => {
    fs.rmSync(mockAppData, { recursive: true, force: true })
  })

  it.each(BEAT_FLASHES)(
    '$name leaves the strobe channel at 0',
    async ({ library, look, strobe }) => {
      const { sends, from } = await play(enabledLights, library, look, strobe)

      expect(new Set(strobeBytes(sends, from))).toEqual(new Set([0]))
    },
  )

  it.each(BEAT_FLASHES)(
    '$name flashes the light through its dimmer once per beat',
    async ({ library, look, strobe }) => {
      const { sends, from, to } = await play(enabledLights, library, look, strobe)

      expect(flashes(sends, 1, from, to)).toBe(BEATS_IN_STROBE)
      expect(flashes(sends, 1, from, to)).toBe(flashes(sends, 11, from, to))
    },
  )

  it("leaves a strobe-row light's strobe channel at 0 under Beat Strobe", async () => {
    const { library, look, strobe } = BEAT_FLASHES[0]
    const { sends, from } = await play(dedicated, library, look, strobe)

    expect(new Set(strobeBytes(sends, from))).toEqual(new Set([0]))
  })
})
