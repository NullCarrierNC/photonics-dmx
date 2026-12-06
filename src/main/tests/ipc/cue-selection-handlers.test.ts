import { beforeEach, describe, it, expect, jest } from '@jest/globals'
import { CueRegistry } from '../../../photonics-dmx/cues/registries/CueRegistry'
import { INetCue, CueStyle } from '../../../photonics-dmx/cues/interfaces/INetCue'
import { ICueGroup } from '../../../photonics-dmx/cues/interfaces/INetCueGroup'
import { CueData, CueType } from '../../../photonics-dmx/cues/types/cueTypes'
import { ILightingController } from '../../../photonics-dmx/controllers/sequencer/interfaces'
import { DmxLightManager } from '../../../photonics-dmx/controllers/DmxLightManager'
import { CONFIG, RENDERER_RECEIVE } from '../../../shared/ipcChannels'

jest.mock('../../utils/windowUtils', () => ({ sendToAllWindows: jest.fn() }))

import { registerCueSelectionConfigHandlers } from '../../ipc/config/cue-selection-handlers'
import { cueDomainBinding, registerCueDomainBinding } from '../../controllers/cueDomainBindings'
import { sendToAllWindows } from '../../utils/windowUtils'
import { calledFromRenderer } from '../helpers/rendererEvent'

class MockCue implements INetCue {
  private _id: string
  constructor(public cueId: string) {
    this._id = `mock-${cueId}`
  }
  get id(): string {
    return this._id
  }
  style = CueStyle.Primary
  async execute(_d: CueData, _c: ILightingController, _l: DmxLightManager): Promise<void> {}
  onStop(): void {}
  onPause(): void {}
  retire(): void {}
}

function makeGroup(id: string): ICueGroup {
  return { id, name: id, cues: new Map([[CueType.Default, new MockCue(`${id}-default`)]]) }
}

const refreshAudioCueSelection = jest.fn()

type Handlers = Map<string, (...args: unknown[]) => unknown>

/** Registers the handlers against a stub ipcMain and the given controller, keyed by channel. */
function registerHandlers(controllerManager: object): Handlers {
  const handlers: Handlers = new Map()
  const ipcMain = {
    handle: (channel: string, fn: (...args: unknown[]) => unknown) =>
      handlers.set(channel, calledFromRenderer(fn)),
    on: jest.fn(),
  }
  registerCueSelectionConfigHandlers(ipcMain as never, controllerManager as never)
  return handlers
}

describe('cue-selection-handlers: enabling a group at runtime', () => {
  let registry: CueRegistry
  let handlers: Handlers

  beforeEach(() => {
    registry = CueRegistry.getInstance()
    registry.reset()
    registry.registerGroup(makeGroup('groupA'))
    registry.registerGroup(makeGroup('groupB'))

    const controllerManager = {
      getConfig: () => ({
        updateCueDomain: jest.fn(async () => {}),
        getPreference: jest.fn(() => ({
          yarg: { disabledCues: {} },
          audio: { disabledCues: {} },
        })),
      }),
      refreshAudioCueSelection,
    }

    handlers = registerHandlers(controllerManager)
  })

  it('makes a group enabled at runtime immediately active and selectable (no restart)', async () => {
    const setEnabled = handlers.get(CONFIG.SET_ENABLED_CUE_GROUPS)!

    // Start with only groupA enabled/active; groupB is disabled (removed from the active set).
    await setEnabled({}, ['groupA'])
    expect(registry.getActiveGroups()).toEqual(['groupA'])
    expect(registry.getCueImplementation(CueType.Default, 'simulated')).not.toBeNull()

    // Re-enable groupB at runtime: it must become active (selectable) without re-registering.
    await setEnabled({}, ['groupA', 'groupB'])
    expect(registry.getActiveGroups()).toEqual(expect.arrayContaining(['groupA', 'groupB']))
    expect(registry.getCueImplementationFromGroup(CueType.Default, 'groupB')).not.toBeNull()
  })

  it.each([
    [CONFIG.SET_ENABLED_AUDIO_CUE_GROUPS, []],
    [CONFIG.SET_DISABLED_AUDIO_CUES, {}],
  ])('%s answers a landed write as saved when applying it throws', async (channel, value) => {
    refreshAudioCueSelection.mockImplementationOnce(() => {
      throw new Error('audio processor gone')
    })

    expect(await handlers.get(channel)!({}, value)).toEqual({
      success: true,
      applyError: 'audio processor gone',
    })
  })
})

describe('cue-selection-handlers: the YARG Preferred Cue List', () => {
  let registry: CueRegistry
  let handlers: Handlers
  let updateCueDomain: jest.Mock<(domain: string, patch: object) => Promise<void>>
  let stored: Record<string, unknown>

  beforeEach(() => {
    jest.mocked(sendToAllWindows).mockClear()
    registry = CueRegistry.getInstance()
    registry.reset()
    registry.setPreferredCueList([])
    registry.registerGroup(makeGroup('groupA'))
    registry.registerGroup(makeGroup('groupB'))
    registry.setEnabledGroups(['groupA', 'groupB'])
    registry.setActiveGroups(['groupA', 'groupB'])

    stored = { disabledCues: {} }
    updateCueDomain = jest.fn(async (_domain: string, patch: object) => {
      stored = { ...stored, ...patch }
    })
    handlers = registerHandlers({
      getConfig: () => ({
        updateCueDomain,
        getPreference: jest.fn(() => ({ yarg: stored })),
      }),
    })
  })

  it('reads an absent list as empty', async () => {
    expect(await handlers.get(CONFIG.GET_PREFERRED_YARG_CUES)!({})).toEqual([])
  })

  it('stores the list, applies it to selection and tells every window', async () => {
    const list = [{ cueType: CueType.Default, groupId: 'groupB', percent: 100 }]

    expect(await handlers.get(CONFIG.SET_PREFERRED_YARG_CUES)!({}, list)).toEqual({
      success: true,
    })

    expect(updateCueDomain).toHaveBeenCalledWith('yarg', { preferredCueList: list })
    expect(await handlers.get(CONFIG.GET_PREFERRED_YARG_CUES)!({})).toEqual(list)
    expect(registry.getCueImplementation(CueType.Default, 'autogen')!.cueId).toBe('groupB-default')
    expect(sendToAllWindows).toHaveBeenCalledWith(
      RENDERER_RECEIVE.YARG_CUE_GROUPS_CHANGED,
      undefined,
    )
  })

  it.each([
    ['a list that is not an array', { cueType: 'Default', groupId: 'groupB', percent: 10 }],
    ['an entry past 100 percent', [{ cueType: 'Default', groupId: 'groupB', percent: 101 }]],
    [
      'a cue type totalling over 100',
      [
        { cueType: 'Default', groupId: 'groupA', percent: 60 },
        { cueType: 'Default', groupId: 'groupB', percent: 50 },
      ],
    ],
    [
      'a repeated cue type and group',
      [
        { cueType: 'Default', groupId: 'groupA', percent: 10 },
        { cueType: 'Default', groupId: 'groupA', percent: 10 },
      ],
    ],
  ])('refuses %s without saving it', async (_label, payload) => {
    const result = await handlers.get(CONFIG.SET_PREFERRED_YARG_CUES)!({}, payload)

    expect(result).toEqual({ success: false, error: expect.any(String) })
    expect(updateCueDomain).not.toHaveBeenCalled()
  })
})

describe('cue-selection-handlers: group weights', () => {
  let registry: CueRegistry
  let handlers: Handlers
  let updateCueDomain: jest.Mock<(domain: string, patch: object) => Promise<void>>
  let stored: Record<string, Record<string, unknown>>

  beforeEach(() => {
    jest.mocked(sendToAllWindows).mockClear()
    registry = CueRegistry.getInstance()
    registry.reset()
    registry.setPreferredCueList([])
    registry.setGroupWeights({})
    registry.registerGroup(makeGroup('groupA'))
    registry.registerGroup(makeGroup('groupB'))
    registry.setEnabledGroups(['groupA', 'groupB'])
    registry.setActiveGroups(['groupA', 'groupB'])
    registry.setStageKitPriority('random')

    stored = { yarg: { disabledCues: {} }, yargMotion: { disabledCues: {} } }
    updateCueDomain = jest.fn(async (domain: string, patch: object) => {
      stored[domain] = { ...stored[domain], ...patch }
    })
    handlers = registerHandlers({
      getConfig: () => ({
        updateCueDomain,
        getPreference: jest.fn(() => stored),
      }),
    })
  })

  it('reads absent weights as none', async () => {
    expect(await handlers.get(CONFIG.GET_CUE_GROUP_WEIGHTS)!({}, 'yargMotion')).toEqual({})
  })

  it('stores the weights, applies them to selection and tells every window', async () => {
    const weights = { groupA: 0, groupB: 70 }

    expect(
      await handlers.get(CONFIG.SET_CUE_GROUP_WEIGHTS)!({}, { domain: 'yarg', weights }),
    ).toEqual({ success: true })

    expect(updateCueDomain).toHaveBeenCalledWith('yarg', { groupWeights: weights })
    expect(await handlers.get(CONFIG.GET_CUE_GROUP_WEIGHTS)!({}, 'yarg')).toEqual(weights)
    expect(registry.getCueImplementation(CueType.Default, 'autogen')!.cueId).toBe('groupB-default')
    expect(sendToAllWindows).toHaveBeenCalledWith(
      RENDERER_RECEIVE.YARG_CUE_GROUPS_CHANGED,
      undefined,
    )
  })

  it.each([
    ['an unknown domain', { domain: 'laser', weights: {} }],
    ['a weight past 100', { domain: 'yarg', weights: { groupA: 101 } }],
    ['a fractional weight', { domain: 'yarg', weights: { groupA: 2.5 } }],
    ['weights that are not an object', { domain: 'yarg', weights: [50] }],
  ])('refuses %s without saving it', async (_label, payload) => {
    const result = await handlers.get(CONFIG.SET_CUE_GROUP_WEIGHTS)!({}, payload)

    expect(result).toEqual({ success: false, error: expect.any(String) })
    expect(updateCueDomain).not.toHaveBeenCalled()
  })

  it('refuses the weights of a domain that does not pick groups by weight', async () => {
    const weighted = cueDomainBinding('yargMotion')
    registerCueDomainBinding({ ...weighted, setGroupWeights: undefined })
    try {
      const refusal = { success: false, error: expect.any(String) }
      expect(
        await handlers.get(CONFIG.SET_CUE_GROUP_WEIGHTS)!(
          {},
          { domain: 'yargMotion', weights: { groupA: 10 } },
        ),
      ).toEqual(refusal)
      expect(await handlers.get(CONFIG.GET_CUE_GROUP_WEIGHTS)!({}, 'yargMotion')).toEqual(refusal)
      expect(updateCueDomain).not.toHaveBeenCalled()
      expect(sendToAllWindows).not.toHaveBeenCalled()
    } finally {
      registerCueDomainBinding(weighted)
    }
  })

  it('refuses to read the weights of an unknown domain', async () => {
    expect(await handlers.get(CONFIG.GET_CUE_GROUP_WEIGHTS)!({}, 'laser')).toEqual({
      success: false,
      error: expect.any(String),
    })
  })
})

describe('cue-selection-handlers: GET/SET serialization per domain', () => {
  it('does not let a mid-flight GET revert a concurrent SET on the registry', async () => {
    const registry = CueRegistry.getInstance()
    registry.reset()
    registry.registerGroup(makeGroup('groupA'))
    registry.registerGroup(makeGroup('groupB'))
    registry.registerGroup(makeGroup('groupC'))

    // Stored state whose knownGroups lags the registry, so the GET reconcile computes a change and
    // therefore issues a write we can park on a barrier while a SET is enqueued behind it.
    const stored = {
      yarg: {
        enabledGroups: ['groupA'],
        knownGroups: ['groupA'],
        disabledCues: {} as Record<string, string[]>,
      },
    }
    let releaseGetWrite!: () => void
    const getWriteBarrier = new Promise<void>((r) => {
      releaseGetWrite = r
    })
    let writes = 0

    const config = {
      getAllPreferences: () => ({ cueDomains: stored, stageKitPrefs: { yargPriority: 'random' } }),
      getPreference: (key: string) => (key === 'cueDomains' ? stored : undefined),
      updateCueDomain: jest.fn(async (domain: 'yarg', patch: Record<string, unknown>) => {
        writes += 1
        if (writes === 1) {
          await getWriteBarrier // hold the GET's write open
        }
        Object.assign(stored[domain], patch)
      }),
    }
    const handlers = registerHandlers({ getConfig: () => config })
    const getEnabled = handlers.get(CONFIG.GET_ENABLED_CUE_GROUPS)!
    const setEnabled = handlers.get(CONFIG.SET_ENABLED_CUE_GROUPS)!

    const getPromise = getEnabled({}) // parks on the write barrier mid-reconcile
    const setPromise = setEnabled({}, ['groupB']) // queued behind the GET on the domain's op chain

    await Promise.resolve()
    releaseGetWrite()
    await Promise.all([getPromise, setPromise])

    // The SET ran strictly after the GET, so the registry reflects the SET, not the GET's snapshot.
    expect(registry.getEnabledGroups()).toEqual(['groupB'])
  })
})
