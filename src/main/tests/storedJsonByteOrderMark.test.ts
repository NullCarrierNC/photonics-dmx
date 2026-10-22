import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

let appRoot = ''
jest.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => appRoot },
}))

import { copyDefaultData } from '../utils/copyDefaultData'
import { readImportFile } from '../ipc/importFile'
import { NOTICE_CACHE_FILE, readNoticeCache } from '../notices/noticeCache'
import { EffectLoader } from '../../photonics-dmx/cues/node/loader/EffectLoader'
import { NodeCueLoader } from '../../photonics-dmx/cues/node/loader/NodeCueLoader'
import { CueRegistry } from '../../photonics-dmx/cues/registries/CueRegistry'
import { AudioCueRegistry } from '../../photonics-dmx/cues/registries/AudioCueRegistry'
import { noopRuntimeBroadcaster } from '../../photonics-dmx/runtime/broadcaster'
import { shippedLibraries } from '../../photonics-dmx/tests/helpers/shippedLibraries'

const DEFAULTS = path.resolve(__dirname, '../../../resources/defaults/node-data')
const BOM = '\uFEFF'

/** A shipped library as a user's own file under `groupId`. */
function userLibrary(shipped: string, groupId: string): Record<string, unknown> {
  const file = JSON.parse(fs.readFileSync(path.join(DEFAULTS, shipped), 'utf-8'))
  delete file.bundled
  delete file.group.isDefault
  file.group = { ...file.group, id: groupId, name: groupId }
  return file
}

function writeWithBom(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, BOM + JSON.stringify(data, null, 2))
}

describe('a stored JSON file saved with a byte order mark', () => {
  let tmp: string

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'photonics-bom-files-'))
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    jest.spyOn(console, 'error').mockImplementation(() => {})
    AudioCueRegistry.getInstance().reset()
  })

  afterEach(() => {
    AudioCueRegistry.getInstance().reset()
    fs.rmSync(tmp, { recursive: true, force: true })
    jest.restoreAllMocks()
  })

  it('keeps a seeded file in place and retires an unshipped one', async () => {
    appRoot = path.join(tmp, 'app')
    const shipped = { cueVersion: 2, group: { id: 'f' } }
    const sourceDir = path.join(appRoot, 'resources/defaults/node-data/cues/yarg')
    fs.mkdirSync(sourceDir, { recursive: true })
    fs.writeFileSync(path.join(sourceDir, 'yarg-fade.json'), JSON.stringify(shipped))
    const folder = path.join(tmp, 'appdata/node-data/cues/yarg')
    writeWithBom(path.join(folder, 'yarg-fade.json'), { ...shipped, bundled: true })
    writeWithBom(path.join(folder, 'yarg-alt1.json'), { cueVersion: 1, bundled: true })

    await copyDefaultData('', path.join(tmp, 'appdata'))

    const names = fs.readdirSync(folder)
    expect(names.filter((n) => n.includes('.corrupt-'))).toEqual([])
    expect(names).toContain('yarg-fade.json')
    expect(names).not.toContain('yarg-alt1.json')
  })

  it('loads a user effect file and a user cue file', async () => {
    writeWithBom(
      path.join(tmp, 'node-data/effects/yarg/my-effects.json'),
      userLibrary('effects/yarg/yarg-core-effects.json', 'my-effects'),
    )
    const motion = path.join(tmp, 'node-data/cues/yarg/my-motion.json')
    writeWithBom(motion, userLibrary('cues/yarg/yarg-motion-default.json', 'my-motion'))
    const effects = new EffectLoader({ baseDir: tmp, shipped: shippedLibraries() })
    const cues = new NodeCueLoader({
      shipped: shippedLibraries(),
      baseDir: tmp,
      registries: {
        yarg: CueRegistry.create(),
        rb3: CueRegistry.create(),
        audio: AudioCueRegistry.getInstance(),
      },
      runtimeBroadcaster: noopRuntimeBroadcaster(),
    })

    try {
      expect((await effects.loadAll()).errors).toEqual([])
      expect((await cues.loadAll()).errors).toEqual([])
      expect((await cues.readFile(motion)).group.id).toBe('my-motion')
    } finally {
      await cues.dispose()
      await effects.dispose()
    }
  })

  it('reads an import the user picked', async () => {
    const picked = path.join(tmp, 'export.json')
    writeWithBom(picked, { group: { id: 'g' } })

    expect(await readImportFile(picked, 'a cue file')).toEqual({
      ok: true,
      value: { group: { id: 'g' } },
    })
  })

  it('reads the cached notice feed', async () => {
    writeWithBom(path.join(tmp, NOTICE_CACHE_FILE), {
      fetchedAt: '2026-10-01T00:00:00Z',
      items: [],
    })

    expect(await readNoticeCache(tmp, [])).toEqual({ fetchedAt: '2026-10-01T00:00:00Z', items: [] })
  })
})
