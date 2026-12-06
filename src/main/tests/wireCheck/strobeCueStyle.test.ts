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

const BUNDLED_YARG = path.resolve(
  __dirname,
  '../../../../resources/defaults/node-data/cues/yarg/yarg-stagekit.json',
)

/** A hand copy of the Stage Kit library as a user group, its strobe cues saved primary. */
function userLibraryWithPrimaryStrobes(): Record<string, unknown> {
  const file = JSON.parse(fs.readFileSync(BUNDLED_YARG, 'utf8'))
  delete file.bundled
  file.group = { id: 'user-strobes', name: 'User Strobes', description: 'hand copy' }
  for (const cue of file.cues) {
    if (cue.kind === 'lighting' && String(cue.cueType).startsWith('Strobe_')) cue.style = 'primary'
  }
  return { 'cues/yarg/user-strobes.json': file }
}

/** A is a front PAR marked "Use as strobe", B a plain front PAR and K a back PAR. */
const rig: WireScenario['rig'] = {
  strobeType: 'AllCapable',
  templates: [
    { id: 'par', fixture: 'rgb', channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 } },
  ],
  lights: [
    { id: 'A', template: 'par', group: 'front', address: 11, strobe: true },
    { id: 'B', template: 'par', group: 'front', address: 21 },
    { id: 'K', template: 'par', group: 'back', address: 31 },
  ],
}

const A = 11
const B = 21
const K = 31

/** The light at `address` as the wire last held it before `beforeMs`. */
function heldBefore(sends: WireSend[], address: number, beforeMs: number): number[] {
  const send = sends.filter((s) => s.ms < beforeMs).at(-1)
  return [0, 1, 2, 3].map((offset) => send?.buffer[address + offset] ?? 0)
}

function white(send: WireSend, address: number): boolean {
  return [0, 1, 2, 3].every((offset) => (send.buffer[address + offset] ?? 0) > 200)
}

describe('a strobe cue saved as a primary look', () => {
  beforeEach(() => {
    mockAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'strobe-cue-style-'))
  })

  afterEach(() => {
    fs.rmSync(mockAppData, { recursive: true, force: true })
  })

  it('keeps the look under it while it runs and once it stops', async () => {
    const look = { type: 'yarg', cue: 'Intro', bpm: 120 } as const
    const { sends, marks } = await runWireScenario(
      {
        name: 'strobe-cue-saved-primary',
        rig,
        cueFiles: userLibraryWithPrimaryStrobes(),
        yargLibrary: 'user-strobes',
        outputRateHz: 44,
        steps: [
          { ...look, durationMs: 1500 },
          { ...look, strobe: 'Strobe_Fast', durationMs: 700, mark: 'strobe' },
          { ...look, durationMs: 1500, mark: 'off' },
        ],
      },
      mockAppData,
    )

    for (const light of [B, K]) {
      const lookShown = heldBefore(sends, light, marks.strobe)
      expect(lookShown.some((value) => value > 0)).toBe(true)
      expect(heldBefore(sends, light, marks.strobe + 300)).toEqual(lookShown)
      expect(heldBefore(sends, light, marks.off + 1000)).toEqual(lookShown)
    }
  })

  it('sends no flash once Strobes Disabled closes on it', async () => {
    const look = { type: 'yarg', cue: 'Chorus', bpm: 120 } as const
    const { sends, marks } = await runWireScenario(
      {
        name: 'strobe-cue-saved-primary-disabled',
        rig,
        cueFiles: userLibraryWithPrimaryStrobes(),
        yargLibrary: 'user-strobes',
        outputRateHz: 44,
        steps: [
          { ...look, durationMs: 1000 },
          { ...look, strobe: 'Strobe_Fast', durationMs: 311 },
          { type: 'master', strobeOutputEnabled: false, mark: 'close' },
          { ...look, strobe: 'Strobe_Fast', durationMs: 900, mark: 'held' },
        ],
      },
      mockAppData,
    )

    const afterClose = sends.filter((s) => s.ms >= marks.close && white(s, A))
    expect(afterClose.map((s) => s.ms - marks.close)).toEqual([])
  })
})
