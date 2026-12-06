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
jest.mock('electron', () => ({
  app: {
    getPath: () => mockAppData,
    isPackaged: false,
    getAppPath: () =>
      jest.requireActual<typeof import('path')>('path').resolve(__dirname, '../../../..'),
  },
}))

import { RegistryInitializer } from '../../controllers/RegistryInitializer'
import {
  cueDomainBinding,
  reconcileAndApplyGroups,
  serializeCueDomainOp,
} from '../../controllers/cueDomainBindings'
import { ConfigurationManager } from '../../../services/configuration/ConfigurationManager'
import type { NodeCueLoader } from '../../../photonics-dmx/cues/node/loader/NodeCueLoader'
import type { EffectLoader } from '../../../photonics-dmx/cues/node/loader/EffectLoader'
import { getCueRegistry } from '../../../photonics-dmx/cues/registries/cueRegistries'
import { AudioCueRegistry } from '../../../photonics-dmx/cues/registries/AudioCueRegistry'
import { noopRuntimeBroadcaster } from '../../../photonics-dmx/runtime/broadcaster'
import { RETIRED_ALT1 } from '../../../photonics-dmx/tests/helpers/retiredLibraries'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import { CueType } from '../../../photonics-dmx/cues/types/cueTypeCatalog'
import type { NodeCueMode } from '../../../photonics-dmx/cues/types/nodeCueTypes'
import type { CueActiveRef } from '../../../services/configuration/cueDomainTypes'

const BUNDLED = path.join(__dirname, '../../../../resources/defaults/node-data')
const LIBRARY = 'yarg-alt1'

describe('a disabled library whose group id changes while the app runs', () => {
  let nodeCueLoader: NodeCueLoader | null
  let effectLoader: EffectLoader | null
  let config: ConfigurationManager
  let libraryPath: string
  let sendToAllWindows: jest.Mock<(channel: string, ...args: unknown[]) => void>
  let applyManualMotionRef: jest.Mock<(mode: NodeCueMode, ref: CueActiveRef) => void>

  const reconcileYarg = () =>
    serializeCueDomainOp('yarg', () => reconcileAndApplyGroups(cueDomainBinding('yarg'), config))

  beforeEach(async () => {
    jest.spyOn(console, 'log').mockImplementation(() => {})
    jest.spyOn(console, 'info').mockImplementation(() => {})
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    mockAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'held-rename-'))
    const dataDir = path.join(mockAppData, 'Photonics.rocks', 'node-data')
    fs.cpSync(path.join(BUNDLED, 'effects', 'yarg'), path.join(dataDir, 'effects', 'yarg'), {
      recursive: true,
    })
    fs.mkdirSync(path.join(dataDir, 'cues', 'yarg'), { recursive: true })
    libraryPath = path.join(dataDir, 'cues', 'yarg', `${LIBRARY}.json`)
    fs.copyFileSync(RETIRED_ALT1, libraryPath)
    getCueRegistry('yarg').reset()
    getCueRegistry('rb3').reset()
    AudioCueRegistry.getInstance().reset()
    config = new ConfigurationManager()
    sendToAllWindows = jest.fn()
    applyManualMotionRef = jest.fn()
    nodeCueLoader = null
    effectLoader = null
    await new RegistryInitializer({
      getConfig: () => config,
      runtimeBroadcaster: noopRuntimeBroadcaster(),
      sendToAllWindows,
      applyManualMotionRef,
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
    await config.updateCueDomain('yarg', { enabledGroups: [], knownGroups: [LIBRARY] })
    await reconcileYarg()
  })

  afterEach(async () => {
    await nodeCueLoader?.dispose()
    await effectLoader?.dispose()
    getCueRegistry('yarg').reset()
    getCueRegistry('rb3').reset()
    AudioCueRegistry.getInstance().reset()
    getCueRegistry('yarg').setGroupWeights({})
    fs.rmSync(mockAppData, { recursive: true, force: true })
    jest.restoreAllMocks()
  })

  const renameLibrary = (toId: string) => {
    const file: { group: { id: string } } = JSON.parse(fs.readFileSync(libraryPath, 'utf-8'))
    file.group.id = toId
    fs.writeFileSync(libraryPath, JSON.stringify(file, null, 2))
  }

  it('stays disabled under its new id through the next reconcile', async () => {
    renameLibrary('my-alt1')

    await nodeCueLoader!.reload()
    await reconcileYarg()

    expect(getCueRegistry('yarg').getAllGroups()).toContain('my-alt1')
    expect(getCueRegistry('yarg').getEnabledGroups()).not.toContain('my-alt1')
    const stored = config.getPreference('cueDomains').yarg
    expect(stored.knownGroups).toEqual(['my-alt1'])
    expect(stored.enabledGroups).toEqual([])
    expect(sendToAllWindows).toHaveBeenCalledWith(
      RENDERER_RECEIVE.YARG_CUE_GROUPS_CHANGED,
      undefined,
    )
  })

  it('carries its group weight over to the new id', async () => {
    await config.updateCueDomain('yarg', { groupWeights: { [LIBRARY]: 0, other: 80 } })
    renameLibrary('my-alt1')

    await nodeCueLoader!.reload()
    await reconcileYarg()

    expect(config.getPreference('cueDomains').yarg.groupWeights).toEqual({
      'other': 80,
      'my-alt1': 0,
    })
    expect(getCueRegistry('yarg').pickGroupByWeight(['my-alt1', 'other'])).toBe('other')
  })

  it('carries its disabled cues, preferred cues and the manual motion pick to the new id', async () => {
    const registry = getCueRegistry('yarg')
    const motionPick = { groupId: LIBRARY, cueId: 'motion-a' }
    await config.updateCueDomain('yarg', {
      enabledGroups: [LIBRARY],
      disabledCues: { [LIBRARY]: [CueType.Verse, CueType.Chorus] },
      preferredCueList: [{ cueType: CueType.Stomp, groupId: LIBRARY, percent: 40 }],
    })
    await config.updateCueDomain('yargMotion', { activeCueRef: motionPick })
    await reconcileYarg()
    expect(registry.getCueImplementation(CueType.Verse)).toBeNull()
    const setPreferredCueList = jest.spyOn(registry, 'setPreferredCueList')

    renameLibrary('my-alt1')
    await nodeCueLoader!.reload()
    await reconcileYarg()
    await serializeCueDomainOp('yargMotion', async () => undefined)

    const yarg = config.getPreference('cueDomains').yarg
    expect(yarg.disabledCues[LIBRARY]).toBeUndefined()
    expect(yarg.disabledCues['my-alt1']).toEqual([CueType.Verse, CueType.Chorus])
    expect(registry.getEnabledGroups()).toEqual(['my-alt1'])
    expect(registry.getCueImplementation(CueType.Verse)).toBeNull()
    expect(registry.getCueImplementation(CueType.Chorus)).toBeNull()
    const preferred = [{ cueType: CueType.Stomp, groupId: 'my-alt1', percent: 40 }]
    expect(yarg.preferredCueList).toEqual(preferred)
    expect(setPreferredCueList).toHaveBeenCalledWith(preferred)
    const movedPick = { groupId: 'my-alt1', cueId: 'motion-a' }
    expect(config.getPreference('cueDomains').yargMotion.activeCueRef).toEqual(movedPick)
    expect(applyManualMotionRef).toHaveBeenCalledWith('yarg', movedPick)
  })
})
