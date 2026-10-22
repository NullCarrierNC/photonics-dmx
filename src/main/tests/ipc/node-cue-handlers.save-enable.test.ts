import { describe, it, expect, jest } from '@jest/globals'

jest.mock('electron', () => ({ dialog: {}, ipcMain: {} }))
jest.mock('../../utils/windowUtils', () => ({ sendToAllWindows: jest.fn() }))

import { setupNodeCueHandlers } from '../../ipc/node-cue-handlers'
import { registerCueSelectionConfigHandlers } from '../../ipc/config/cue-selection-handlers'
import { sendToAllWindows } from '../../utils/windowUtils'
import { CONFIG, NODE_CUES, RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import { CueRegistry } from '../../../photonics-dmx/cues/registries/CueRegistry'
import { getCueRegistry } from '../../../photonics-dmx/cues/registries/cueRegistries'
import { CueType } from '../../../photonics-dmx/cues/types/cueTypes'
import { CueStyle, INetCue } from '../../../photonics-dmx/cues/interfaces/INetCue'
import { ICueGroup } from '../../../photonics-dmx/cues/interfaces/INetCueGroup'
import type { IAudioCue } from '../../../photonics-dmx/cues/interfaces/IAudioCue'
import { AudioCueRegistry } from '../../../photonics-dmx/cues/registries/AudioCueRegistry'
import type { NodeCueKind } from '../../../photonics-dmx/cues/types/nodeCueTypes'
import { calledFromRenderer } from '../helpers/rendererEvent'

class MockCue implements INetCue {
  constructor(public cueId: string) {}
  get id(): string {
    return `mock-${this.cueId}`
  }
  style = CueStyle.Primary
  async execute(): Promise<void> {}
  onStop(): void {}
  onPause(): void {}
  retire(): void {}
}

function makeGroup(id: string): ICueGroup {
  return { id, name: id, cues: new Map([[CueType.Default, new MockCue(`${id}-default`)]]) }
}

/** What a save payload carries for a group, holding one cue of each kind given. */
function savedFile(groupId: string, kinds: NodeCueKind[]) {
  return { group: { id: groupId }, cues: kinds.map((kind) => ({ kind })) }
}

const lightingFile = (groupId: string) => savedFile(groupId, ['lighting'])

/** A registry for the mode, holding motion libraries registered by id. */
function motionRegistry(mode: 'yarg' | 'rb3' | 'audio') {
  if (mode === 'audio') {
    const registry = AudioCueRegistry.getInstance()
    registry.reset()
    const program: IAudioCue = {
      id: 'program',
      cueType: 'program',
      name: 'Program',
      description: '',
      execute: jest.fn(async () => {}) as IAudioCue['execute'],
    }
    return {
      registry,
      register: (id: string) =>
        registry.registerGroup({
          id,
          name: id,
          description: '',
          cues: new Map(),
          motionCues: new Map([['m', program]]),
        }),
    }
  }
  const registry = mode === 'rb3' ? getCueRegistry('rb3') : CueRegistry.getInstance()
  registry.reset()
  return {
    registry,
    register: (id: string) =>
      registry.registerGroup({
        ...makeGroup(id),
        motionCues: new Map([['m', new MockCue(`${id}-m`)]]),
      }),
  }
}

describe('node-cue save opts the saved group in', () => {
  it('enables a newly-saved yarg group and refreshes the known baseline in one write', async () => {
    const registry = CueRegistry.getInstance()
    registry.reset()
    registry.registerGroup(makeGroup('groupA'))
    registry.registerGroup(makeGroup('newGroup'))

    const stored = {
      yarg: {
        enabledGroups: ['groupA'],
        knownGroups: ['groupA'],
        disabledCues: {} as Record<string, string[]>,
      },
    }
    const config = {
      getPreference: (key: string) => (key === 'cueDomains' ? stored : undefined),
      isPreferencesHeld: () => false,
      updateCueDomain: jest.fn(async (domain: 'yarg', patch: Record<string, unknown>) => {
        Object.assign(stored[domain], patch)
      }),
    }
    const loader = {
      saveFile: jest.fn(async () => ({ success: true })),
      getModes: () => ['yarg', 'audio', 'rb3'],
    }
    const controllerManager = {
      getConfig: () => config,
      getNodeCueLoader: () => loader,
      refreshAudioCueSelection: jest.fn(),
    }

    const handlers = new Map<string, (...args: unknown[]) => unknown>()
    const ipcMain = {
      handle: (channel: string, fn: (...args: unknown[]) => unknown) =>
        handlers.set(channel, calledFromRenderer(fn)),
      on: jest.fn(),
    }
    setupNodeCueHandlers(ipcMain as never, controllerManager as never)

    await handlers.get(NODE_CUES.SAVE)!(
      {},
      { mode: 'yarg', filename: 'f.json', content: lightingFile('newGroup') },
    )

    expect(registry.getEnabledGroups()).toEqual(expect.arrayContaining(['groupA', 'newGroup']))
    expect(stored.yarg.enabledGroups).toEqual(expect.arrayContaining(['groupA', 'newGroup']))
    expect(stored.yarg.knownGroups).toEqual(expect.arrayContaining(['groupA', 'newGroup']))
    // One combined enabled+known write for the change.
    expect(config.updateCueDomain).toHaveBeenCalledTimes(1)
  })

  it('answers the save as saved with the enable failure beside it', async () => {
    const registry = CueRegistry.getInstance()
    registry.reset()
    registry.registerGroup(makeGroup('newGroup'))

    const stored = { yarg: { enabledGroups: [], knownGroups: [], disabledCues: {} } }
    const config = {
      getPreference: (key: string) => (key === 'cueDomains' ? stored : undefined),
      isPreferencesHeld: () => false,
      updateCueDomain: jest.fn(async () => {
        throw new Error('Failed to save configuration: disk full')
      }),
    }
    const loader = {
      saveFile: jest.fn(async () => ({ success: true, path: '/cues/yarg/f.json' })),
      getModes: () => ['yarg', 'audio', 'rb3'],
    }
    const controllerManager = {
      getConfig: () => config,
      getNodeCueLoader: () => loader,
      refreshAudioCueSelection: jest.fn(),
    }
    const handlers = new Map<string, (...args: unknown[]) => unknown>()
    const ipcMain = {
      handle: (channel: string, fn: (...args: unknown[]) => unknown) =>
        handlers.set(channel, calledFromRenderer(fn)),
      on: jest.fn(),
    }
    setupNodeCueHandlers(ipcMain as never, controllerManager as never)

    const result = await handlers.get(NODE_CUES.SAVE)!(
      {},
      { mode: 'yarg', filename: 'f.json', content: lightingFile('newGroup') },
    )

    expect(result).toEqual({
      success: true,
      path: '/cues/yarg/f.json',
      groupEnableError: 'Failed to save configuration: disk full',
    })
    expect(loader.saveFile).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['yarg', RENDERER_RECEIVE.YARG_CUE_GROUPS_CHANGED],
    ['rb3', RENDERER_RECEIVE.RB3_CUE_GROUPS_CHANGED],
  ] as const)('tells every window when a %s save enables its group', async (mode, event) => {
    const registry = mode === 'rb3' ? getCueRegistry('rb3') : CueRegistry.getInstance()
    registry.reset()
    registry.registerGroup(makeGroup('newGroup'))
    const empty = { enabledGroups: [], knownGroups: [], disabledCues: {} }
    const stored = { yarg: { ...empty }, rb3: { ...empty } }
    const config = {
      getPreference: (key: string) => (key === 'cueDomains' ? stored : undefined),
      isPreferencesHeld: () => false,
      updateCueDomain: jest.fn(async () => undefined),
    }
    const loader = {
      saveFile: jest.fn(async () => ({ success: true })),
      getModes: () => ['yarg', 'audio', 'rb3'],
    }
    const controllerManager = {
      getConfig: () => config,
      getNodeCueLoader: () => loader,
      refreshAudioCueSelection: jest.fn(),
      refreshRb3CueSelection: jest.fn(),
    }
    const handlers = new Map<string, (...args: unknown[]) => unknown>()
    const ipcMain = {
      handle: (channel: string, fn: (...args: unknown[]) => unknown) =>
        handlers.set(channel, calledFromRenderer(fn)),
      on: jest.fn(),
    }
    setupNodeCueHandlers(ipcMain as never, controllerManager as never)
    jest.mocked(sendToAllWindows).mockClear()

    await handlers.get(NODE_CUES.SAVE)!(
      {},
      { mode, filename: 'f.json', content: lightingFile('newGroup') },
    )

    expect(sendToAllWindows).toHaveBeenCalledWith(event, undefined)
  })

  it.each(['yarg', 'rb3'] as const)(
    'makes a %s group the save enables selectable straight away',
    async (mode) => {
      const registry = mode === 'rb3' ? getCueRegistry('rb3') : CueRegistry.getInstance()
      registry.reset()
      registry.registerGroup(makeGroup('groupA'))
      registry.registerGroup(makeGroup('savedGroup'))
      registry.disableGroup('savedGroup')
      const stored = {
        [mode]: {
          enabledGroups: ['groupA'],
          knownGroups: ['groupA', 'savedGroup'],
          disabledCues: {},
        },
      }
      const config = {
        getPreference: (key: string) => (key === 'cueDomains' ? stored : undefined),
        isPreferencesHeld: () => false,
        updateCueDomain: jest.fn(async (domain: string, patch: Record<string, unknown>) => {
          Object.assign(stored[domain], patch)
        }),
      }
      const loader = {
        saveFile: jest.fn(async () => ({ success: true })),
        getModes: () => ['yarg', 'audio', 'rb3'],
      }
      const controllerManager = {
        getConfig: () => config,
        getNodeCueLoader: () => loader,
        refreshAudioCueSelection: jest.fn(),
        refreshRb3CueSelection: jest.fn(),
      }
      const handlers = new Map<string, (...args: unknown[]) => unknown>()
      const ipcMain = {
        handle: (channel: string, fn: (...args: unknown[]) => unknown) =>
          handlers.set(channel, calledFromRenderer(fn)),
        on: jest.fn(),
      }
      setupNodeCueHandlers(ipcMain as never, controllerManager as never)

      await handlers.get(NODE_CUES.SAVE)!(
        {},
        { mode, filename: 'f.json', content: lightingFile('savedGroup') },
      )

      expect(registry.getActiveGroups()).toEqual(expect.arrayContaining(['groupA', 'savedGroup']))
      if (mode === 'rb3') {
        expect(controllerManager.refreshRb3CueSelection).toHaveBeenCalled()
      }
    },
  )

  it.each([
    ['yarg', 'yargMotion', RENDERER_RECEIVE.YARG_MOTION_CUE_GROUPS_CHANGED],
    ['rb3', 'rb3Motion', RENDERER_RECEIVE.RB3_MOTION_CUE_GROUPS_CHANGED],
    ['audio', 'audioMotion', RENDERER_RECEIVE.AUDIO_MOTION_CUE_GROUPS_CHANGED],
  ] as const)(
    'enables a saved %s motion library for motion selection',
    async (mode, domain, event) => {
      const { registry, register } = motionRegistry(mode)
      register('motion-a')
      register('motion-u')
      registry.setEnabledMotionGroups(['motion-a'])
      const ids = ['motion-a', 'motion-u']
      const empty = { enabledGroups: [], knownGroups: [], disabledCues: {} }
      const stored: Record<string, typeof empty | Record<string, unknown>> = {
        yarg: { ...empty },
        rb3: { ...empty },
        audio: { ...empty },
        [domain]: { enabledGroups: ids, knownGroups: ids, disabledCues: {} },
      }
      const config = {
        getPreference: (key: string) => (key === 'cueDomains' ? stored : undefined),
        isPreferencesHeld: () => false,
        updateCueDomain: jest.fn(async () => undefined),
      }
      const loader = {
        saveFile: jest.fn(async () => ({ success: true })),
        getModes: () => ['yarg', 'audio', 'rb3'],
      }
      const controllerManager = {
        getConfig: () => config,
        getNodeCueLoader: () => loader,
        refreshAudioCueSelection: jest.fn(),
        refreshRb3CueSelection: jest.fn(),
      }
      const handlers = new Map<string, (...args: unknown[]) => unknown>()
      const ipcMain = {
        handle: (channel: string, fn: (...args: unknown[]) => unknown) =>
          handlers.set(channel, calledFromRenderer(fn)),
        on: jest.fn(),
      }
      setupNodeCueHandlers(ipcMain as never, controllerManager as never)
      jest.mocked(sendToAllWindows).mockClear()

      await handlers.get(NODE_CUES.SAVE)!(
        {},
        { mode, filename: 'f.json', content: savedFile('motion-u', ['motion']) },
      )

      expect(registry.getEnabledMotionGroups()).toEqual(ids)
      expect(sendToAllWindows).toHaveBeenCalledWith(event, undefined)
    },
  )

  it('reconciles a save after a group selection already being written', async () => {
    const registry = CueRegistry.getInstance()
    registry.reset()
    registry.registerGroup(makeGroup('groupA'))
    registry.registerGroup(makeGroup('groupB'))
    registry.registerGroup(makeGroup('savedGroup'))
    const stored = {
      yarg: {
        enabledGroups: ['groupA', 'groupB'],
        knownGroups: ['groupA', 'groupB', 'savedGroup'],
        disabledCues: {},
      },
    }
    let releaseSet: () => void = () => undefined
    const setLanded = new Promise<void>((resolve) => {
      releaseSet = resolve
    })
    const config = {
      getPreference: (key: string) => (key === 'cueDomains' ? stored : undefined),
      isPreferencesHeld: () => false,
      updateCueDomain: jest.fn(async (domain: 'yarg', patch: Record<string, unknown>) => {
        if (config.updateCueDomain.mock.calls.length === 1) {
          await setLanded
        }
        Object.assign(stored[domain], patch)
      }),
    }
    const loader = {
      saveFile: jest.fn(async () => ({ success: true })),
      getModes: () => ['yarg', 'audio', 'rb3'],
    }
    const controllerManager = {
      getConfig: () => config,
      getNodeCueLoader: () => loader,
      refreshAudioCueSelection: jest.fn(),
      refreshRb3CueSelection: jest.fn(),
    }
    const handlers = new Map<string, (...args: unknown[]) => unknown>()
    const ipcMain = {
      handle: (channel: string, fn: (...args: unknown[]) => unknown) =>
        handlers.set(channel, calledFromRenderer(fn)),
      on: jest.fn(),
    }
    registerCueSelectionConfigHandlers(ipcMain as never, controllerManager as never)
    setupNodeCueHandlers(ipcMain as never, controllerManager as never)

    const set = handlers.get(CONFIG.SET_ENABLED_CUE_GROUPS)!({}, ['groupA'])
    const save = handlers.get(NODE_CUES.SAVE)!(
      {},
      { mode: 'yarg', filename: 'f.json', content: lightingFile('savedGroup') },
    )
    await new Promise((resolve) => setImmediate(resolve))
    releaseSet()
    await Promise.all([set, save])

    expect(stored.yarg.enabledGroups).toEqual(['groupA', 'savedGroup'])
    expect(registry.getEnabledGroups().sort()).toEqual(['groupA', 'savedGroup'])
  })
})
