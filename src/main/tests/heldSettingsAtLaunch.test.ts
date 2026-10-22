import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

let appData = ''
jest.mock('electron', () => ({
  app: {
    getPath: () => appData,
    isPackaged: false,
    getAppPath: () => path.resolve(__dirname, '../../..'),
  },
}))

jest.mock('fs', () => {
  const actual = jest.requireActual<typeof import('fs')>('fs')
  return { ...actual, readFileSync: jest.fn(actual.readFileSync) }
})
jest.mock('fs/promises', () => {
  const actual = jest.requireActual<typeof import('fs/promises')>('fs/promises')
  return { ...actual, readFile: jest.fn(actual.readFile) }
})

import * as fsp from 'fs/promises'
import { ConfigurationManager } from '../../services/configuration/ConfigurationManager'
import { copyDefaultData } from '../utils/copyDefaultData'
import { NodeCueLoader } from '../../photonics-dmx/cues/node/loader/NodeCueLoader'
import { EffectLoader } from '../../photonics-dmx/cues/node/loader/EffectLoader'
import { CueRegistry } from '../../photonics-dmx/cues/registries/CueRegistry'
import { getCueRegistry } from '../../photonics-dmx/cues/registries/cueRegistries'
import { AudioCueRegistry } from '../../photonics-dmx/cues/registries/AudioCueRegistry'
import { noopRuntimeBroadcaster } from '../../photonics-dmx/runtime/broadcaster'
import { shippedLibraries } from '../../photonics-dmx/tests/helpers/shippedLibraries'
import {
  CUE_DOMAIN_BINDINGS,
  applyAllEnabledGroupsFromConfig,
} from '../controllers/cueDomainBindings'

jest.setTimeout(60_000)

const HISTORICAL = path.join(__dirname, '../../photonics-dmx/tests/historical')
const actualFs = jest.requireActual<typeof import('fs')>('fs')
const actualFsp = jest.requireActual<typeof import('fs/promises')>('fs/promises')
const readSync = jest.mocked(fs.readFileSync)
const readAsync = jest.mocked(fsp.readFile)

// Links need a privilege Windows does not give by default.
const itWithLinks = process.platform === 'win32' ? it.skip : it

const lockError = (): Error => Object.assign(new Error('EBUSY: held'), { code: 'EBUSY' })

/** Fails every read of a file named `name`, the way a process holding it open refuses one. */
function holdReads(name: string): void {
  const held = (file: unknown): boolean => path.basename(String(file)) === name
  readSync.mockImplementation(((file: fs.PathOrFileDescriptor, options?: never) => {
    if (held(file)) throw lockError()
    return actualFs.readFileSync(file, options)
  }) as typeof fs.readFileSync)
  readAsync.mockImplementation((async (file: never, options?: never) => {
    if (held(file)) throw lockError()
    return actualFsp.readFile(file, options)
  }) as typeof fsp.readFile)
}

function releaseReads(): void {
  readSync.mockImplementation(actualFs.readFileSync)
  readAsync.mockImplementation(actualFsp.readFile)
}

interface HistoricalManifest {
  sets: { id: string; files: { file: string; to: string; bundled?: boolean }[] }[]
}

/** A fresh settings folder holding the files of the historical install set with that id. */
function seedSet(id: string): string {
  appData = actualFs.mkdtempSync(path.join(os.tmpdir(), 'photonics-held-'))
  const baseDir = path.join(appData, 'Photonics.rocks')
  const manifest: HistoricalManifest = JSON.parse(
    actualFs.readFileSync(path.join(HISTORICAL, 'manifest.json'), 'utf-8'),
  )
  const set = manifest.sets.find((s) => s.id === id)
  if (!set) throw new Error(`the historical corpus has no set ${id}`)
  for (const file of set.files) {
    const dest = path.join(baseDir, file.to)
    actualFs.mkdirSync(path.dirname(dest), { recursive: true })
    const data = JSON.parse(actualFs.readFileSync(path.join(HISTORICAL, file.file), 'utf-8'))
    if (file.bundled) data.bundled = true
    actualFs.writeFileSync(dest, JSON.stringify(data, null, 2))
  }
  return baseDir
}

/**
 * Runs the launch order through the startup group reconcile. Held reads are let go once the
 * settings have loaded, or once the reconcile has run.
 */
async function launch(baseDir: string, release: 'afterConfig' | 'afterReconcile'): Promise<void> {
  const config = new ConfigurationManager()
  if (release === 'afterConfig') releaseReads()
  for (const binding of CUE_DOMAIN_BINDINGS) {
    await binding.applyStartupSettings?.(config)
  }
  await copyDefaultData('', baseDir)
  const effectLoader = new EffectLoader({ baseDir, shipped: shippedLibraries() })
  await effectLoader.loadAll()
  AudioCueRegistry.getInstance().reset()
  const loader = new NodeCueLoader({
    baseDir,
    shipped: shippedLibraries(),
    registries: {
      yarg: CueRegistry.getInstance(),
      rb3: getCueRegistry('rb3'),
      audio: AudioCueRegistry.getInstance(),
    },
    effectLoader,
    runtimeBroadcaster: noopRuntimeBroadcaster(),
  })
  try {
    await loader.loadAll()
    await applyAllEnabledGroupsFromConfig(config, () => {})
    await config.settled()
  } finally {
    releaseReads()
    await loader.dispose()
    await effectLoader.dispose()
  }
}

describe('a settings file held at launch', () => {
  beforeEach(() => {
    for (const level of ['log', 'info', 'warn', 'debug', 'error'] as const) {
      jest.spyOn(console, level).mockImplementation(() => {})
    }
  })

  afterEach(() => {
    releaseReads()
    AudioCueRegistry.getInstance().reset()
    actualFs.rmSync(appData, { recursive: true, force: true })
    jest.restoreAllMocks()
  })

  it('keeps the stored group selection of a prefs.json held through the settings load', async () => {
    const baseDir = seedSet('v0.7.0-alpha.7-launched')
    const prefsPath = path.join(baseDir, 'prefs.json')
    const stored = actualFs.readFileSync(prefsPath, 'utf-8')
    holdReads('prefs.json')

    await launch(baseDir, 'afterConfig')

    const onDisk = JSON.parse(actualFs.readFileSync(prefsPath, 'utf-8'))
    expect(onDisk.data.cueDomains.yarg.enabledGroups).not.toContain('yarg-fade')
    expect(actualFs.readFileSync(prefsPath, 'utf-8')).toBe(stored)
  })

  it('sets nothing aside while the lock lasts through the reconcile', async () => {
    const baseDir = seedSet('v0.7.0-alpha.7-launched')
    const prefsPath = path.join(baseDir, 'prefs.json')
    const stored = actualFs.readFileSync(prefsPath, 'utf-8')
    holdReads('prefs.json')

    await launch(baseDir, 'afterReconcile')

    expect(actualFs.readdirSync(baseDir).filter((n) => n.startsWith('prefs.'))).toEqual([
      'prefs.json',
    ])
    expect(actualFs.readFileSync(prefsPath, 'utf-8')).toBe(stored)
  })

  itWithLinks('writes nothing at the missing target of a prefs.json link', async () => {
    const baseDir = seedSet('v0.7.0-alpha.7-launched')
    const prefsPath = path.join(baseDir, 'prefs.json')
    const syncTarget = path.join(appData, 'Sync', 'prefs.json')
    actualFs.rmSync(prefsPath)
    actualFs.mkdirSync(path.dirname(syncTarget), { recursive: true })
    actualFs.symlinkSync(syncTarget, prefsPath)

    await launch(baseDir, 'afterConfig')

    expect(actualFs.existsSync(syncTarget)).toBe(false)
  })

  it('leaves dmxRigs.json as stored while lights.json is held', async () => {
    appData = actualFs.mkdtempSync(path.join(os.tmpdir(), 'photonics-held-'))
    const baseDir = path.join(appData, 'Photonics.rocks')
    actualFs.mkdirSync(baseDir, { recursive: true })
    for (const name of ['dmxRigs.json', 'lights.json', 'prefs.json']) {
      actualFs.copyFileSync(path.join(HISTORICAL, 'v0.6.2-alpha.6', name), path.join(baseDir, name))
    }
    const rigsPath = path.join(baseDir, 'dmxRigs.json')
    const stored = actualFs.readFileSync(rigsPath, 'utf-8')
    holdReads('lights.json')

    const config = new ConfigurationManager()
    releaseReads()
    await config.settled()

    expect(actualFs.readFileSync(rigsPath, 'utf-8')).toBe(stored)
    await config.saveDmxRig(config.getDmxRigs()[0])
    expect(actualFs.readdirSync(baseDir).filter((n) => n.startsWith('dmxRigs.v1-'))).toHaveLength(1)
  })
})
