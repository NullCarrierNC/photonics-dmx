import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { NodeCueLoader } from '../../../../cues/node/loader/NodeCueLoader'
import { CueRegistry } from '../../../../cues/registries/CueRegistry'
import { AudioCueRegistry } from '../../../../cues/registries/AudioCueRegistry'
import { noopRuntimeBroadcaster } from '../../../../runtime/broadcaster'
import { shippedLibraries } from '../../../helpers/shippedLibraries'
import { NODE_FILE_VERSION } from '../../../../cues/types/nodeCueTypes'

const ALT1 = path.join(__dirname, '../../../historical/v0.5.5-alpha.5/yarg-alt1.json')
const MOTION = path.join(
  __dirname,
  '../../../../../../resources/defaults/node-data/cues/yarg/yarg-motion-default.json',
)

interface CueJson {
  cueType?: string
  nodes: { actions: Array<{ color: { brightness: { source: string; value: unknown } } }> }
}

interface CueFileJson {
  bundled?: boolean
  group: { id: string; name: string; isDefault?: boolean }
  cues: CueJson[]
}

interface MotionFileJson extends Omit<CueFileJson, 'cues'> {
  cues: Array<{
    name: string
    nodes: {
      actions?: Array<{ motionPattern?: { fanSpread?: unknown }; position?: { angle?: unknown } }>
    }
  }>
}

describe('reporting a cue file that does not load', () => {
  let baseDir: string
  let loader: NodeCueLoader

  beforeEach(() => {
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    jest.spyOn(console, 'error').mockImplementation(() => {})
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cue-file-load-errors-'))
    AudioCueRegistry.getInstance().reset()
    loader = new NodeCueLoader({
      shipped: shippedLibraries(),
      baseDir,
      registries: {
        yarg: CueRegistry.create(),
        rb3: CueRegistry.create(),
        audio: AudioCueRegistry.getInstance(),
      },
      runtimeBroadcaster: noopRuntimeBroadcaster(),
    })
  })

  afterEach(async () => {
    await loader.dispose()
    AudioCueRegistry.getInstance().reset()
    fs.rmSync(baseDir, { recursive: true, force: true })
    jest.restoreAllMocks()
  })

  it('names the cue that failed when a file has no cue left to register', async () => {
    const file: CueFileJson = JSON.parse(fs.readFileSync(ALT1, 'utf-8'))
    const dischord = file.cues.find((cue) => cue.cueType === 'Dischord')
    if (!dischord) throw new Error('the library has no Dischord cue')
    dischord.nodes.actions[0].color.brightness = { source: 'literal', value: 'blinding' }
    file.bundled = false
    file.group = { id: 'user-broken', name: 'User broken', isDefault: false }
    file.cues = [dischord]
    const cuesDir = path.join(baseDir, 'node-data', 'cues', 'yarg')
    fs.mkdirSync(cuesDir, { recursive: true })
    fs.writeFileSync(path.join(cuesDir, 'user-broken.json'), JSON.stringify(file, null, 2))

    const result = await loader.loadAll()

    expect(result.failed).toBe(1)
    expect(result.errors).toEqual([
      expect.stringMatching(
        /^user-broken\.json: .*cue 'Dischord'.*'blinding' is not a known Brightness/,
      ),
    ])
  })

  it('reports a file of a newer format version with both versions', async () => {
    const file: CueFileJson = JSON.parse(fs.readFileSync(ALT1, 'utf-8'))
    file.bundled = false
    file.group = { id: 'user-newer', name: 'User newer', isDefault: false }
    const cuesDir = path.join(baseDir, 'node-data', 'cues', 'yarg')
    fs.mkdirSync(cuesDir, { recursive: true })
    fs.writeFileSync(
      path.join(cuesDir, 'user-newer.json'),
      JSON.stringify({ ...file, version: NODE_FILE_VERSION + 1 }, null, 2),
    )

    const result = await loader.loadAll()

    expect(result.failed).toBe(1)
    expect(result.errors).toEqual([
      `user-newer.json: Written by a newer Photonics (file format ${NODE_FILE_VERSION + 1}, this build reads up to ${NODE_FILE_VERSION}). Update Photonics to use it.`,
    ])
    const [summary] = loader.getSummary().yarg
    expect(summary.errors).toEqual([
      `Written by a newer Photonics (file format ${NODE_FILE_VERSION + 1}, this build reads up to ${NODE_FILE_VERSION}). Update Photonics to use it.`,
    ])
  })

  it('refuses a motion cue whose fan spread reads 1e999', async () => {
    const file: MotionFileJson = JSON.parse(fs.readFileSync(MOTION, 'utf-8'))
    const wave = file.cues.find((cue) => cue.name === 'Wave (Slow)')
    const pattern = wave?.nodes.actions?.find((action) => action.motionPattern)?.motionPattern
    if (!wave || !pattern) throw new Error('the library has no Wave (Slow) motion pattern')
    pattern.fanSpread = { source: 'literal', value: 'INF' }
    file.bundled = false
    file.group = { id: 'user-motion', name: 'User motion', isDefault: false }
    file.cues = [wave]
    const cuesDir = path.join(baseDir, 'node-data', 'cues', 'yarg')
    fs.mkdirSync(cuesDir, { recursive: true })
    const text = JSON.stringify(file, null, 2).replace('"INF"', '1e999')
    fs.writeFileSync(path.join(cuesDir, 'user-motion.json'), text)

    const result = await loader.loadAll()

    expect(result.failed).toBe(1)
    expect(result.errors).toEqual([
      expect.stringMatching(
        /^user-motion\.json: .*motionPattern\.fanSpread must be a finite number/,
      ),
    ])
  })

  it('refuses a motion cue whose set-position angle reads 1e999', async () => {
    const file: MotionFileJson = JSON.parse(fs.readFileSync(MOTION, 'utf-8'))
    const vogue = file.cues.find((cue) => cue.name === 'Vogue (Slow)')
    const position = vogue?.nodes.actions?.find((action) => action.position)?.position
    if (!vogue || !position) throw new Error('the library has no Vogue (Slow) set-position')
    position.angle = { source: 'literal', value: 'INF' }
    file.bundled = false
    file.group = { id: 'user-motion', name: 'User motion', isDefault: false }
    file.cues = [vogue]
    const cuesDir = path.join(baseDir, 'node-data', 'cues', 'yarg')
    fs.mkdirSync(cuesDir, { recursive: true })
    const text = JSON.stringify(file, null, 2).replace('"INF"', '1e999')
    fs.writeFileSync(path.join(cuesDir, 'user-motion.json'), text)

    const result = await loader.loadAll()

    expect(result.failed).toBe(1)
    expect(result.errors).toEqual([
      expect.stringMatching(/^user-motion\.json: .*position\.angle must be a finite number/),
    ])
  })
})
