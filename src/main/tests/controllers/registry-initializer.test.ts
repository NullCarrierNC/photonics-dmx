import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'

// ConfigFile and the loaders resolve their base directory from app.getPath('appData').
jest.mock('electron', () => ({
  app: {
    getPath: jest.fn(() => '/tmp/photonics-test'),
    isPackaged: false,
    getAppPath: () =>
      jest.requireActual<typeof import('path')>('path').resolve(__dirname, '../../../..'),
  },
}))
import { CueRegistry } from '../../../photonics-dmx/cues/registries/CueRegistry'
import { EffectLoader } from '../../../photonics-dmx/cues/node/loader/EffectLoader'
import { NodeCueLoader } from '../../../photonics-dmx/cues/node/loader/NodeCueLoader'
import { RegistryInitializer } from '../../controllers/RegistryInitializer'
import { noopRuntimeBroadcaster } from '../../../photonics-dmx/runtime/broadcaster'
import type { CueFileLoadReport } from '../../../shared/ipcTypes'
import { CUE_CONSISTENCY_WINDOW_MS_DEFAULT } from '../../../shared/cueConsistencyWindow'

const EMPTY_LOAD = { loaded: 0, failed: 0, errors: [], migrations: [], unsaved: [], renames: [] }

/** An initializer that keeps the loaders it is handed, as the controller graph does. */
function loaderHoldingInitializer() {
  const held: { effect: EffectLoader | null; nodeCue: NodeCueLoader | null } = {
    effect: null,
    nodeCue: null,
  }
  const reports: CueFileLoadReport[] = []
  const init = new RegistryInitializer({
    getConfig: () => {
      throw new Error('the loaders read no preferences')
    },
    runtimeBroadcaster: noopRuntimeBroadcaster(),
    sendToAllWindows: () => {},
    pushValidationError: (report) => reports.push(report),
    refreshAudioCueSelection: () => {},
    getNodeCueLoader: () => held.nodeCue,
    setNodeCueLoader: (loader) => {
      held.nodeCue = loader
    },
    getEffectLoader: () => held.effect,
    setEffectLoader: (loader) => {
      held.effect = loader
    },
  })
  return { init, held, reports }
}

describe('RegistryInitializer', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('initializeCueRegistry applies enabled groups, consistency window, preferred cues and group weights from preferences', async () => {
    const registry = {
      setEnabledGroups: jest.fn(),
      getAllGroups: jest.fn().mockReturnValue(['g1', 'g2']),
      setCueConsistencyWindow: jest.fn(),
      setCueGroupSelectionMode: jest.fn(),
      setDisabledCues: jest.fn(),
      setPreferredCueList: jest.fn(),
      setStageKitPriority: jest.fn(),
      setGroupWeights: jest.fn(),
    }
    const getInstance = jest.spyOn(CueRegistry, 'getInstance').mockReturnValue(registry as never)

    const getPreference = jest.fn((k: string) => {
      if (k === 'cueDomains') {
        return {
          yarg: {
            enabledGroups: ['a'],
            knownGroups: [],
            disabledCues: { m: [] },
            preferredCueList: [{ cueType: 'Chorus', groupId: 'a', percent: 40 }],
            groupWeights: { a: 80 },
            consistencyWindowMs: 120,
          },
        }
      }
      if (k === 'stageKitPrefs') return { yargPriority: 'never' }
      throw new Error(`unexpected key ${k}`)
    })
    const getCueGroupSelectionMode = jest.fn().mockReturnValue('oncePerSong' as const)
    const config = { getPreference, getCueGroupSelectionMode } as never
    const init = new RegistryInitializer({
      getConfig: () => config,
      runtimeBroadcaster: noopRuntimeBroadcaster(),
      sendToAllWindows: () => {
        // noop
      },
      pushValidationError: () => {
        // noop
      },
      refreshAudioCueSelection: () => {
        // noop
      },
      getNodeCueLoader: () => null,
      setNodeCueLoader: () => {
        // noop
      },
      getEffectLoader: () => null,
      setEffectLoader: () => {
        // noop
      },
    })

    await init.initializeCueRegistry('yarg')

    expect(getInstance).toHaveBeenCalled()
    expect(registry.setEnabledGroups).toHaveBeenCalledWith(['a'])
    expect(registry.setCueConsistencyWindow).toHaveBeenCalledWith(120)
    expect(registry.setCueGroupSelectionMode).toHaveBeenCalledWith('oncePerSong')
    expect(registry.setStageKitPriority).toHaveBeenCalledWith('never')
    expect(registry.setPreferredCueList).toHaveBeenCalledWith([
      { cueType: 'Chorus', groupId: 'a', percent: 40 },
    ])
    expect(registry.setGroupWeights).toHaveBeenCalledWith({ a: 80 })
  })

  it('initializeCueRegistry falls back to random, the default window, no preferred cues and no group weights when none are stored', async () => {
    const registry = {
      setEnabledGroups: jest.fn(),
      getAllGroups: jest.fn().mockReturnValue(['g1', 'g2']),
      setCueConsistencyWindow: jest.fn(),
      setCueGroupSelectionMode: jest.fn(),
      setDisabledCues: jest.fn(),
      setPreferredCueList: jest.fn(),
      setStageKitPriority: jest.fn(),
      setGroupWeights: jest.fn(),
    }
    jest.spyOn(CueRegistry, 'getInstance').mockReturnValue(registry as never)

    const getPreference = jest.fn((k: string) => {
      if (k === 'cueDomains') {
        return {
          yarg: { enabledGroups: ['a'], knownGroups: [], disabledCues: { m: [] } },
        }
      }
      if (k === 'stageKitPrefs') return undefined
      throw new Error(`unexpected key ${k}`)
    })
    const getCueGroupSelectionMode = jest.fn().mockReturnValue('withinSong' as const)
    const config = { getPreference, getCueGroupSelectionMode } as never
    const init = new RegistryInitializer({
      getConfig: () => config,
      runtimeBroadcaster: noopRuntimeBroadcaster(),
      sendToAllWindows: () => {
        // noop
      },
      pushValidationError: () => {
        // noop
      },
      refreshAudioCueSelection: () => {
        // noop
      },
      getNodeCueLoader: () => null,
      setNodeCueLoader: () => {
        // noop
      },
      getEffectLoader: () => null,
      setEffectLoader: () => {
        // noop
      },
    })

    await init.initializeCueRegistry('yarg')

    expect(registry.setStageKitPriority).toHaveBeenCalledWith('random')
    expect(registry.setCueConsistencyWindow).toHaveBeenCalledWith(CUE_CONSISTENCY_WINDOW_MS_DEFAULT)
    expect(registry.setPreferredCueList).toHaveBeenCalledWith([])
    expect(registry.setGroupWeights).toHaveBeenCalledWith({})
  })
})

describe.each([
  { name: 'effect', Loader: EffectLoader, start: 'initializeEffectLoader', source: 'effect' },
  {
    name: 'node cue',
    Loader: NodeCueLoader,
    start: 'initializeNodeCueLoader',
    source: 'node-cue',
  },
] as const)('RegistryInitializer $name loader', ({ Loader, start, source }) => {
  beforeEach(() => {
    for (const LoaderClass of [EffectLoader, NodeCueLoader]) {
      jest.spyOn(LoaderClass.prototype, 'loadAll').mockResolvedValue(EMPTY_LOAD)
      jest.spyOn(LoaderClass.prototype, 'startWatching').mockResolvedValue(undefined)
      jest.spyOn(LoaderClass.prototype, 'dispose').mockResolvedValue(undefined)
    }
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('reports a file that wants a new name', async () => {
    const renames = ['a:b.json: Windows cannot hold this name.']
    jest.mocked(Loader.prototype.loadAll).mockResolvedValueOnce({ ...EMPTY_LOAD, renames })
    const { init, reports } = loaderHoldingInitializer()

    await init[start]()

    expect(reports).toEqual([{ source, errors: [], migrations: [], unsaved: [], renames }])
  })

  it.each(['loadAll', 'startWatching'] as const)(
    'loads again on a retry after its first %s failed',
    async (failing) => {
      jest
        .mocked(Loader.prototype[failing])
        .mockRejectedValueOnce(new Error('cue folder unreadable'))
      const { init, held } = loaderHoldingInitializer()

      await expect(init[start]()).rejects.toThrow('cue folder unreadable')
      const loadsBeforeRetry = jest.mocked(Loader.prototype.loadAll).mock.calls.length
      await init[start]()

      expect(jest.mocked(Loader.prototype.loadAll).mock.calls.length).toBe(loadsBeforeRetry + 1)
      expect(jest.mocked(Loader.prototype.dispose)).toHaveBeenCalledTimes(1)
      expect(held.effect).not.toBeNull()
      if (start === 'initializeNodeCueLoader') expect(held.nodeCue).not.toBeNull()
    },
  )
})
