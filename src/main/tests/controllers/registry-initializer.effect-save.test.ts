import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'

// A save reports its own change, so the loaders' file watchers stand in as inert emitters. Real
// ones spend seconds scanning and closing on a busy machine.
jest.mock('chokidar', () => {
  const { EventEmitter } = jest.requireActual<typeof import('events')>('events')
  const watch = () => Object.assign(new EventEmitter(), { close: () => Promise.resolve() })
  return { __esModule: true, default: { watch }, watch }
})

let mockAppData = ''
jest.mock('electron', () => ({
  app: {
    getPath: () => mockAppData,
    isPackaged: false,
    getAppPath: () =>
      jest.requireActual<typeof import('path')>('path').resolve(__dirname, '../../../..'),
  },
}))

import { RegistryInitializer } from '../../controllers/RegistryInitializer'
import type { NodeCueLoader } from '../../../photonics-dmx/cues/node/loader/NodeCueLoader'
import type { EffectLoader } from '../../../photonics-dmx/cues/node/loader/EffectLoader'
import { getCueRegistry } from '../../../photonics-dmx/cues/registries/cueRegistries'
import { AudioCueRegistry } from '../../../photonics-dmx/cues/registries/AudioCueRegistry'
import { noopRuntimeBroadcaster } from '../../../photonics-dmx/runtime/broadcaster'

const BUNDLED = path.join(__dirname, '../../../../resources/defaults/node-data')

/** A bundled cue library file, as far as the group list reads it. */
interface LibraryFile {
  group: { id: string }
  cues: { effects?: { effectFileId: string }[] }[]
}

function isLibraryFile(value: unknown): value is LibraryFile {
  return (
    typeof value === 'object' &&
    value !== null &&
    'group' in value &&
    'cues' in value &&
    Array.isArray(value.cues)
  )
}

/** The bundled YARG groups with a cue that raises an effect from the effect file `effectFileId`. */
function groupsRaising(effectFileId: string): string[] {
  const dir = path.join(BUNDLED, 'cues', 'yarg')
  return fs
    .readdirSync(dir)
    .filter((file) => file.endsWith('.json'))
    .map((file): unknown => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf-8')))
    .filter(isLibraryFile)
    .filter((file) =>
      file.cues.some((cue) => cue.effects?.some((effect) => effect.effectFileId === effectFileId)),
    )
    .map((file) => file.group.id)
    .sort()
}

function copyBundled(kind: 'cues' | 'effects', dataDir: string): void {
  const from = path.join(BUNDLED, kind, 'yarg')
  const to = path.join(dataDir, 'node-data', kind, 'yarg')
  fs.mkdirSync(to, { recursive: true })
  for (const file of fs.readdirSync(from).filter((f) => f.endsWith('.json'))) {
    fs.copyFileSync(path.join(from, file), path.join(to, file))
  }
}

describe('RegistryInitializer effect save', () => {
  let nodeCueLoader: NodeCueLoader | null
  let effectLoader: EffectLoader | null

  beforeEach(async () => {
    jest.spyOn(console, 'log').mockImplementation(() => {})
    jest.spyOn(console, 'info').mockImplementation(() => {})
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    mockAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'registry-initializer-'))
    const dataDir = path.join(mockAppData, 'Photonics.rocks')
    copyBundled('cues', dataDir)
    copyBundled('effects', dataDir)
    getCueRegistry('yarg').reset()
    getCueRegistry('rb3').reset()
    AudioCueRegistry.getInstance().reset()
    nodeCueLoader = null
    effectLoader = null
    await new RegistryInitializer({
      getConfig: () => {
        throw new Error('not read while loading')
      },
      runtimeBroadcaster: noopRuntimeBroadcaster(),
      sendToAllWindows: () => {},
      pushValidationError: () => {},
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

  it('reloads only the cue files that use the saved effect file', async () => {
    const yarg = getCueRegistry('yarg')
    const before = new Map(yarg.getAllGroups().map((id) => [id, yarg.getGroup(id)]))
    const cuesReloaded = new Promise((resolve) => nodeCueLoader!.once('changed', resolve))
    const saved = JSON.parse(
      fs.readFileSync(path.join(BUNDLED, 'effects', 'yarg', 'yarg-fade-effects.json'), 'utf-8'),
    )

    await effectLoader!.saveFile('yarg', 'yarg-fade-effects.json', saved)
    await cuesReloaded

    const rebuilt = [...before].filter(([id, group]) => yarg.getGroup(id) !== group)
    expect(rebuilt.map(([id]) => id).sort()).toEqual(groupsRaising('yarg-fade-effects'))
  })
})
