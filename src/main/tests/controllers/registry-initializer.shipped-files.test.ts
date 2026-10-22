import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'

jest.mock('chokidar', () => {
  const { EventEmitter } = jest.requireActual<typeof import('events')>('events')
  const watch = () => Object.assign(new EventEmitter(), { close: () => Promise.resolve() })
  return { __esModule: true, default: { watch }, watch }
})

let mockAppData = ''
let mockAppPath = ''
jest.mock('electron', () => ({
  app: {
    getPath: () => mockAppData,
    isPackaged: false,
    getAppPath: () => mockAppPath,
  },
}))

import { RegistryInitializer } from '../../controllers/RegistryInitializer'
import type { NodeCueLoader } from '../../../photonics-dmx/cues/node/loader/NodeCueLoader'
import type { EffectLoader } from '../../../photonics-dmx/cues/node/loader/EffectLoader'
import { getCueRegistry } from '../../../photonics-dmx/cues/registries/cueRegistries'
import { AudioCueRegistry } from '../../../photonics-dmx/cues/registries/AudioCueRegistry'
import { noopRuntimeBroadcaster } from '../../../photonics-dmx/runtime/broadcaster'
import type { CueFileLoadReport } from '../../../shared/ipcTypes'

const PROJECT = path.resolve(__dirname, '../../../..')
const BUNDLED = path.join(PROJECT, 'resources/defaults/node-data')
const HISTORICAL = path.join(__dirname, '../../../photonics-dmx/tests/historical')

interface LibraryJson {
  group: Record<string, unknown>
  [field: string]: unknown
}

const readJson = (filePath: string): LibraryJson => JSON.parse(fs.readFileSync(filePath, 'utf-8'))

const transparentNote = /Transparent through a variable.* now reads black/

describe('RegistryInitializer with copies of shipped libraries', () => {
  let dataDir: string
  let nodeCueLoader: NodeCueLoader | null
  let effectLoader: EffectLoader | null
  let reports: CueFileLoadReport[]

  const folder = (kind: 'cues' | 'effects'): string => path.join(dataDir, 'node-data', kind, 'yarg')

  const write = (kind: 'cues' | 'effects', name: string, data: unknown): void =>
    fs.writeFileSync(path.join(folder(kind), name), JSON.stringify(data, null, 2))

  /** The summary the loader of `kind` holds for the file `name`. */
  function summaryOf(kind: 'cues' | 'effects', name: string) {
    const summaries = kind === 'cues' ? nodeCueLoader!.getSummary() : effectLoader!.getSummary()
    const summary = summaries.yarg.find((s) => path.basename(s.path) === name)
    if (!summary) throw new Error(`${name} has no summary`)
    return summary
  }

  async function initialize(): Promise<void> {
    await new RegistryInitializer({
      getConfig: () => {
        throw new Error('not read while loading')
      },
      runtimeBroadcaster: noopRuntimeBroadcaster(),
      sendToAllWindows: () => {},
      pushValidationError: (report) => reports.push(report),
      refreshAudioCueSelection: () => {},
      getNodeCueLoader: () => nodeCueLoader,
      setNodeCueLoader: (loader) => {
        nodeCueLoader = loader
      },
      getEffectLoader: () => effectLoader,
      setEffectLoader: (loader) => {
        effectLoader = loader
      },
    }).initializeNodeCueLoader()
  }

  beforeEach(() => {
    for (const level of ['log', 'info', 'warn', 'error'] as const) {
      jest.spyOn(console, level).mockImplementation(() => {})
    }
    mockAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'registry-initializer-shipped-'))
    mockAppPath = PROJECT
    reports = []
    dataDir = path.join(mockAppData, 'Photonics.rocks')
    for (const kind of ['cues', 'effects'] as const) {
      fs.cpSync(path.join(BUNDLED, kind, 'yarg'), folder(kind), { recursive: true })
    }
    getCueRegistry('yarg').reset()
    getCueRegistry('rb3').reset()
    AudioCueRegistry.getInstance().reset()
    nodeCueLoader = null
    effectLoader = null
  })

  afterEach(async () => {
    await nodeCueLoader?.dispose()
    await effectLoader?.dispose()
    getCueRegistry('yarg').reset()
    getCueRegistry('rb3').reset()
    AudioCueRegistry.getInstance().reset()
    fs.rmSync(mockAppData, { recursive: true, force: true })
    jest.restoreAllMocks()
  })

  it('serves the Stage Kit library from its shipped file and refuses a copy beside it', async () => {
    write(
      'cues',
      'yarg-stagekit - Copy.json',
      readJson(path.join(folder('cues'), 'yarg-stagekit.json')),
    )

    await initialize()

    expect(summaryOf('cues', 'yarg-stagekit.json').errors).toBeUndefined()
    expect(summaryOf('cues', 'yarg-stagekit - Copy.json').errors).toEqual([
      expect.stringContaining("yarg-stagekit.json already uses group id 'yarg-stagekit'"),
    ])
    expect(getCueRegistry('yarg').getStageKitGroupId()).toBe('yarg-stagekit')
  })

  it('serves an effect library from its shipped file and refuses a copy beside it', async () => {
    const shipped = readJson(path.join(folder('effects'), 'yarg-core-effects.json'))
    write('effects', 'yarg-core-effects - Copy.json', shipped)

    await initialize()

    expect(summaryOf('effects', 'yarg-core-effects.json').errors).toBeUndefined()
    expect(summaryOf('effects', 'yarg-core-effects - Copy.json').errors).toEqual([
      expect.stringContaining("yarg-core-effects.json already uses group id 'yarg-core-effects'"),
    ])
  })

  it('reports a copy a shipped file takes its group id from at launch as refused', async () => {
    write(
      'cues',
      'yarg-stagekit - Copy.json',
      readJson(path.join(folder('cues'), 'yarg-stagekit.json')),
    )
    write(
      'effects',
      'yarg-core-effects - Copy.json',
      readJson(path.join(folder('effects'), 'yarg-core-effects.json')),
    )

    await initialize()

    const errorsFrom = (source: string) => reports.find((r) => r.source === source)?.errors
    expect(errorsFrom('node-cue')).toEqual([
      expect.stringMatching(/^yarg-stagekit - Copy\.json: .*already uses group id 'yarg-stagekit'/),
    ])
    expect(errorsFrom('effect')).toEqual([
      expect.stringMatching(
        /^yarg-core-effects - Copy\.json: .*already uses group id 'yarg-core-effects'/,
      ),
    ])
  })

  it('gives a marked copy of the Stage Kit library under its own group id no designation', async () => {
    const shipped = readJson(path.join(folder('cues'), 'yarg-stagekit.json'))
    fs.rmSync(path.join(folder('cues'), 'yarg-stagekit.json'))
    write('cues', 'zzz-stagekit.json', {
      ...shipped,
      group: { ...shipped.group, id: 'my-stagekit' },
    })

    await initialize()

    const yarg = getCueRegistry('yarg')
    expect(yarg.getStageKitGroupId()).toBeNull()
    expect(yarg.getDefaultGroupId()).not.toBe('my-stagekit')
  })

  it('loads a marked copy of a library an older build shipped on the older rules', async () => {
    write(
      'cues',
      'my-alt1-copy.json',
      readJson(path.join(HISTORICAL, 'v0.7.0-alpha.7/yarg-alt1.json')),
    )

    await initialize()

    expect(summaryOf('cues', 'my-alt1-copy.json').migrations).toEqual(
      expect.arrayContaining([expect.stringMatching(transparentNote)]),
    )
  })

  it('loads a marked copy under a group id of its own on the current rules', async () => {
    const fade = readJson(path.join(folder('cues'), 'yarg-fade.json'))
    write('cues', 'my-fade.json', { ...fade, group: { ...fade.group, id: 'my-fade' } })
    const effects = readJson(path.join(folder('effects'), 'yarg-core-effects.json'))
    write('effects', 'my-effects.json', {
      ...effects,
      group: { ...effects.group, id: 'my-effects' },
    })

    await initialize()

    expect(summaryOf('cues', 'my-fade.json').migrations).toBeUndefined()
    expect(summaryOf('effects', 'my-effects.json').migrations).toBeUndefined()
  })

  it("reads this build's libraries on the current rules in a build that ships them at a later cueVersion", async () => {
    const exported = readJson(path.join(folder('effects'), 'yarg-core-effects.json'))
    mockAppPath = path.join(mockAppData, 'later-build')
    const laterDefaults = path.join(mockAppPath, 'resources/defaults/node-data')
    fs.cpSync(BUNDLED, laterDefaults, { recursive: true })
    const laterPath = path.join(laterDefaults, 'effects/yarg/yarg-core-effects.json')
    const later = readJson(laterPath)
    fs.writeFileSync(
      laterPath,
      JSON.stringify({ ...later, cueVersion: Number(later.cueVersion) + 1 }),
    )

    await initialize()

    expect(summaryOf('effects', 'yarg-core-effects.json').migrations).toBeUndefined()
    expect(effectLoader!.migrateOlderFile(exported).older).toEqual([])
  })

  it('brings an import of a library an older build shipped onto the older rules', async () => {
    await initialize()
    const exported = readJson(path.join(HISTORICAL, 'v0.7.0-alpha.7/yarg-alt1.json'))

    const changes = nodeCueLoader!.migrateOlderFile(exported)

    expect(changes.older).toEqual(expect.arrayContaining([expect.stringMatching(transparentNote)]))
  })
})
