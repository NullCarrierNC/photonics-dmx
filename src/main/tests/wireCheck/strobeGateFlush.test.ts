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

const BUNDLED_YARG = path.resolve(
  __dirname,
  '../../../../resources/defaults/node-data/cues/yarg/yarg-stagekit.json',
)

/** A hand copy of the Stage Kit library whose strobes flash the whole front row. */
function frontRowStrobes(): WireScenario['cueFiles'] {
  const file = JSON.parse(fs.readFileSync(BUNDLED_YARG, 'utf8'))
  delete file.bundled
  file.group = { id: 'user-strobes', name: 'User Strobes', description: 'hand copy' }
  for (const cue of file.cues) {
    for (const node of cue.nodes?.logic ?? []) {
      if (node.dataProperty === 'strobe-lights-array') node.dataProperty = 'front-lights-array'
    }
  }
  return { 'cues/yarg/user-strobes.json': file }
}

/** A is a front PAR marked "Use as strobe" and B a plain front PAR. */
const rig: WireScenario['rig'] = {
  strobeType: 'AllCapable',
  templates: [
    { id: 'par', fixture: 'rgb', channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 } },
  ],
  lights: [
    { id: 'A', template: 'par', group: 'front', address: 1, strobe: true },
    { id: 'B', template: 'par', group: 'front', address: 5 },
  ],
}

const B = 5

interface Source {
  label: string
  fields: Partial<WireScenario>
  look: (durationMs: number) => WireScenario['steps'][number]
  strobe: (durationMs: number) => WireScenario['steps'][number]
}

const SOURCES: Source[] = [
  {
    label: 'a YARG strobe on the front row',
    fields: { cueFiles: frontRowStrobes(), yargLibrary: 'user-strobes' },
    look: (durationMs) => ({ type: 'yarg', cue: 'Intro', bpm: 120, durationMs }),
    strobe: (durationMs) => ({
      type: 'yarg',
      cue: 'Intro',
      bpm: 120,
      strobe: 'Strobe_Slow',
      durationMs,
    }),
  },
  {
    label: 'Arena Flash',
    fields: { audioLibrary: 'audio-rock' },
    look: (durationMs) => ({
      type: 'audio',
      cue: 'audio-rock-power-chord',
      level: 0.6,
      bpm: 120,
      durationMs,
    }),
    strobe: (durationMs) => ({
      type: 'audio',
      cue: 'audio-rock-power-chord',
      strobe: 'audio-rock-arena-flash',
      level: 0.6,
      bpm: 120,
      durationMs,
    }),
  },
]

describe('Strobes Disabled pressed while a strobe flashes a light outside the strobe group', () => {
  beforeEach(() => {
    mockAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'strobe-gate-flush-'))
  })

  afterEach(() => {
    fs.rmSync(mockAppData, { recursive: true, force: true })
  })

  it.each(SOURCES)(
    'sends no more of the flash from $label',
    async ({ label, fields, ...steps }) => {
      const { sends, marks } = await runWireScenario(
        {
          name: label,
          rig,
          outputRateHz: 44,
          ...fields,
          steps: [
            steps.look(500),
            steps.strobe(30),
            { type: 'master', strobeOutputEnabled: false, mark: 'close' },
            steps.strobe(500),
          ],
        },
        mockAppData,
      )

      const white = (buffer: Readonly<Record<number, number>>): boolean =>
        [0, 1, 2, 3].every((offset) => (buffer[B + offset] ?? 0) > 200)
      expect(sends.some((send) => send.ms < marks.close && white(send.buffer))).toBe(true)
      expect(
        sends.filter((send) => send.ms >= marks.close && white(send.buffer)).map((s) => s.ms),
      ).toEqual([])
    },
  )
})
