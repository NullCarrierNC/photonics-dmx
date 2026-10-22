import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'

jest.mock('electron', () => ({ dialog: {}, ipcMain: {}, app: { isPackaged: false } }))
jest.mock('../../utils/windowUtils', () => ({
  sendToAllWindows: jest.fn(),
  hasBrowserWindows: () => false,
  mainRuntimeBroadcaster: { emit: jest.fn() },
  nodeExecutionTelemetry: { setDebugEnabled: jest.fn(), watch: jest.fn(), forget: jest.fn() },
}))

import { setupNodeCueHandlers } from '../../ipc/node-cue-handlers'
import { NODE_CUES } from '../../../shared/ipcChannels'
import {
  NodeCueLoader,
  registerNodeCueKindStrategy,
  __resetNodeCueKindStrategiesForTests,
} from '../../../photonics-dmx/cues/node/loader/NodeCueLoader'
import { validateNodeCueFile } from '../../../photonics-dmx/cues/node/schema/validation'
import { CueRegistry } from '../../../photonics-dmx/cues/registries/CueRegistry'
import { AudioCueRegistry } from '../../../photonics-dmx/cues/registries/AudioCueRegistry'
import type { NodeCueFile } from '../../../photonics-dmx/cues/types/nodeCueTypes'
import { noopRuntimeBroadcaster } from '../../../photonics-dmx/runtime/broadcaster'
import { fakeIpcMain } from '../helpers/simulationHost'
import { restartGraph, stubbedManager } from '../controllers/lifecycleStub'
import { shippedLibraries } from '../../../photonics-dmx/tests/helpers/shippedLibraries'

const FADE = path.join(process.cwd(), 'resources/defaults/node-data/cues/yarg/yarg-fade.json')

/** A user yarg file holding the first bundled fade cue, in a group named `groupName`. */
function userFile(groupName: string): NodeCueFile {
  const fade = JSON.parse(fs.readFileSync(FADE, 'utf-8'))
  const result = validateNodeCueFile({
    ...fade,
    bundled: false,
    group: { id: 'user-group', name: groupName },
    cues: [fade.cues[0]],
  })
  if (!result.valid) throw new Error(result.errors.join(', '))
  return result.data
}

describe('a cue kind refusing a save', () => {
  let baseDir: string
  let loader: NodeCueLoader

  const saved = (): string => path.join(baseDir, 'node-data', 'cues', 'yarg', 'user.json')

  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {})
    __resetNodeCueKindStrategiesForTests()
    registerNodeCueKindStrategy({
      kind: 'test-kind',
      claimsFile: () => true,
      registerFile: async () => {},
      unregisterFile: () => {},
      saveRefusals: (file) =>
        file.group.name === 'Refused' ? [`group '${file.group.name}' is not taken`] : [],
    })
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cue-kind-save-refusals-'))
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
    __resetNodeCueKindStrategiesForTests()
    // Takes out only what a save writes, one entry at a time, so anything else left fails the test.
    fs.rmSync(saved(), { force: true })
    for (let dir = path.dirname(saved()); dir !== path.dirname(baseDir); dir = path.dirname(dir)) {
      if (fs.existsSync(dir)) fs.rmdirSync(dir)
    }
    jest.restoreAllMocks()
  })

  it('refuses the save with the kind reasons and writes nothing', async () => {
    await expect(loader.saveFile('yarg', 'user.json', userFile('Refused'))).rejects.toThrow(
      "group 'Refused' is not taken",
    )

    expect(fs.existsSync(saved())).toBe(false)
  })

  it('reports the refusal to the renderer from the save channel', async () => {
    const graph = Object.assign(restartGraph(), { getNodeCueLoader: () => loader })
    const { manager } = stubbedManager({ graph })
    const ipc = fakeIpcMain()
    setupNodeCueHandlers(ipc.ipcMain, manager)

    const result = await ipc.invoke(NODE_CUES.SAVE, {
      mode: 'yarg',
      filename: 'user.json',
      content: userFile('Refused'),
    })

    expect(result).toEqual({ success: false, error: "group 'Refused' is not taken" })
    expect(fs.existsSync(saved())).toBe(false)
  })

  it('saves a file the kind does not refuse', async () => {
    await expect(loader.saveFile('yarg', 'user.json', userFile('Taken'))).resolves.toEqual({
      success: true,
      path: saved(),
    })

    expect(fs.existsSync(saved())).toBe(true)
  })
})
