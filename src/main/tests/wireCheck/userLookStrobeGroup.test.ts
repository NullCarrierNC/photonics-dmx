import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { describe, expect, it, jest } from '@jest/globals'
import type { WireScenario } from '../../wireCheck/wireScenario'
import { runWireScenario } from '../../wireCheck/runWireScenario'
import type {
  AudioNodeCueDefinition,
  NetNodeCueDefinition,
} from '../../../photonics-dmx/cues/types/nodeCueTypes'

let mockAppData = ''

jest.mock('electron', () => ({
  app: { getPath: () => mockAppData, isPackaged: false },
}))

jest.setTimeout(120000)

const BUNDLED_CUES = path.resolve(__dirname, '../../../../resources/defaults/node-data/cues')
const BUNDLED_YARG = path.join(BUNDLED_CUES, 'yarg/yarg-stagekit.json')
const BUNDLED_AUDIO = path.join(BUNDLED_CUES, 'audio/audio-stagekit.json')
const BUNDLED_MOTION = path.join(BUNDLED_CUES, 'yarg/yarg-motion-default.json')

type EntryPoint = 'strobe-lights-array' | 'literal strobe group'

/** The bundled Strobe Fast graph saved as a user's Frenzy look, as the cue editor copies a cue. */
function userFrenzyLibrary(entry: EntryPoint): Record<string, unknown> {
  const bundled = JSON.parse(fs.readFileSync(BUNDLED_YARG, 'utf-8'))
  const strobe = bundled.cues.find((cue: NetNodeCueDefinition) => cue.id === 'cue-skv2-strobe-fast')
  const cue = JSON.parse(JSON.stringify(strobe).split('cue-skv2-strobe-fast').join('user-frenzy'))
  cue.name = 'Frenzy Flash'
  cue.cueType = 'Frenzy'
  cue.style = 'primary'
  if (entry === 'literal strobe group') {
    for (const action of cue.nodes.actions) {
      action.target.groups = { source: 'literal', value: 'strobe' }
    }
  }
  return {
    version: bundled.version,
    mode: 'yarg',
    group: { id: 'user-flash', name: 'User Flash', description: 'A user library' },
    cues: [cue],
  }
}

/** The bundled audio Strobe Fast graph, whose effect raisers name the strobe group, as a look. */
function userAudioLookLibrary(): Record<string, unknown> {
  const bundled = JSON.parse(fs.readFileSync(BUNDLED_AUDIO, 'utf-8'))
  const strobe = bundled.cues.find(
    (cue: AudioNodeCueDefinition) => cue.id === 'cue-sk-audio-strobe-fast',
  )
  const cue = JSON.parse(JSON.stringify(strobe).split('audio-sk-strobe-fast').join('user-look'))
  cue.id = 'user-audio-look'
  cue.name = 'Flash Look'
  cue.style = 'primary'
  return {
    version: bundled.version,
    mode: 'audio',
    group: { id: 'user-audio-flash', name: 'User Audio Flash', description: 'A user library' },
    cues: [cue],
  }
}

/** U is the light the strobe group holds, N2 and N3 plain PARs beside it. */
function rig(strobeType: 'AllCapable' | 'Dedicated'): WireScenario['rig'] {
  return {
    strobeType,
    templates: [
      { id: 'par', fixture: 'rgb', channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 } },
    ],
    lights: [
      strobeType === 'Dedicated'
        ? { id: 'U', template: 'par', group: 'strobe', address: 1 }
        : { id: 'U', template: 'par', group: 'front', address: 1, strobe: true },
      { id: 'N2', template: 'par', group: 'front', address: 5 },
      { id: 'N3', template: 'par', group: 'front', address: 9 },
    ],
  }
}

type Sends = Array<{ ms: number; buffer: Readonly<Record<number, number>> }>

/** U's dark-to-white edges in [from, to). */
function flashes(sends: Sends, from: number, to: number): number {
  let lit = false
  let count = 0
  for (const send of sends) {
    if (send.ms < from || send.ms >= to) continue
    const white = Math.min(send.buffer[2] ?? 0, send.buffer[3] ?? 0, send.buffer[4] ?? 0)
    if (white >= 200 && !lit) count += 1
    lit = white >= 200
  }
  return count
}

/** U's flashes while Strobes are enabled, and from 100 ms after they are disabled. */
async function strobeLightFlashes(
  strobeType: 'AllCapable' | 'Dedicated',
  play: (durationMs: number, mark?: string) => WireScenario['steps'][number],
  library: Pick<WireScenario, 'yargLibrary' | 'audioLibrary' | 'cueFiles'>,
): Promise<{ enabled: number; disabled: number }> {
  mockAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'user-look-strobe-'))
  const run = await runWireScenario(
    {
      name: `user look on the strobe group, ${strobeType}`,
      rig: rig(strobeType),
      ...library,
      steps: [
        play(1500, 'on'),
        { type: 'master', strobeOutputEnabled: false, mark: 'off' },
        play(1500),
      ],
    },
    mockAppData,
  )
  const sends = run.sends.filter((send) => send.wireId === 'sacn')
  return {
    enabled: flashes(sends, 300, run.marks.off),
    disabled: flashes(sends, run.marks.off + 100, run.endMs),
  }
}

describe.each(['AllCapable', 'Dedicated'] as const)('a %s rig', (strobeType) => {
  it.each(['strobe-lights-array', 'literal strobe group'] as const)(
    'never flashes the strobe light from a user Frenzy look that reads the %s',
    async (entry) => {
      const result = await strobeLightFlashes(
        strobeType,
        (durationMs, mark) => ({ type: 'yarg', cue: 'Frenzy', bpm: 120, durationMs, mark }),
        {
          yargLibrary: 'user-flash',
          cueFiles: { 'cues/yarg/user-flash.json': userFrenzyLibrary(entry) },
        },
      )

      expect(result).toEqual({ enabled: 0, disabled: 0 })
    },
  )

  it('never flashes the strobe light from a user audio look whose effect raiser names the strobe group', async () => {
    const result = await strobeLightFlashes(
      strobeType,
      (durationMs, mark) => ({
        type: 'audio',
        cue: 'user-look',
        level: 0.6,
        bpm: 120,
        durationMs,
        mark,
      }),
      {
        audioLibrary: 'user-audio-flash',
        cueFiles: { 'cues/audio/user-audio-flash.json': userAudioLookLibrary() },
      },
    )

    expect(result).toEqual({ enabled: 0, disabled: 0 })
  })

  it('flashes the strobe light from the bundled Strobe Fast while Strobes are enabled', async () => {
    const result = await strobeLightFlashes(
      strobeType,
      (durationMs, mark) => ({
        type: 'yarg',
        cue: 'Default',
        strobe: 'Strobe_Fast',
        bpm: 120,
        durationMs,
        mark,
      }),
      { yargLibrary: 'yarg-stagekit' },
    )

    expect(result.enabled).toBeGreaterThan(5)
    expect(result.disabled).toBe(0)
  })
})

/** The bundled clockwise sweep saved as a user's motion cue aimed at the strobe group. */
function userStrobeMotionLibrary(): Record<string, unknown> {
  const bundled = JSON.parse(fs.readFileSync(BUNDLED_MOTION, 'utf-8'))
  const sweep = bundled.cues.find((cue: NetNodeCueDefinition) => cue.id === 'motion-cw-sync-slow')
  const cue = JSON.parse(JSON.stringify(sweep))
  cue.id = 'user-strobe-sweep'
  cue.name = 'Strobe Row Sweep'
  for (const action of cue.nodes.actions) {
    action.target.groups = { source: 'literal', value: 'strobe' }
  }
  return {
    version: bundled.version,
    mode: 'yarg',
    group: { id: 'user-motion', name: 'User Motion', description: 'A user library' },
    cues: [cue],
  }
}

describe('a Dedicated rig with a moving head in the strobe row', () => {
  it('moves the head from a user motion cue aimed at the strobe group', async () => {
    mockAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'user-motion-strobe-'))
    const run = await runWireScenario(
      {
        name: 'user motion cue on the strobe group',
        rig: {
          strobeType: 'Dedicated',
          templates: [
            {
              id: 'head',
              fixture: 'rgb/mh',
              channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, pan: 5, tilt: 6 },
            },
          ],
          lights: [{ id: 'H', template: 'head', group: 'strobe', address: 1 }],
        },
        yargLibrary: 'yarg-stagekit',
        motion: { groupId: 'user-motion', cueId: 'user-strobe-sweep' },
        cueFiles: { 'cues/yarg/user-motion.json': userStrobeMotionLibrary() },
        steps: [{ type: 'yarg', cue: 'Default', bpm: 120, durationMs: 2000 }],
      },
      mockAppData,
    )
    const pans = new Set(
      run.sends.filter((send) => send.wireId === 'sacn').map((send) => send.buffer[5] ?? 0),
    )

    expect(pans.size).toBeGreaterThan(10)
  })
})
