/**
 * IPC tests for SAVE_AUDIO_CONFIG: validation, persistence, device-change restart, the hot-update
 * path and the audio enable/disable routing.
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { CONFIG, RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import { registerAudioMotionConfigHandlers } from '../../ipc/config/audio-motion-handlers'
import { withCollaboratorGetters } from './managerFacades'
import { sendToAllWindows } from '../../utils/windowUtils'
import { CueRegistry } from '../../../photonics-dmx/cues/registries/CueRegistry'
import { calledFromRenderer } from '../helpers/rendererEvent'
import type { IpcErrorResult, IpcSuccessResult } from '../../../shared/ipcTypes'

const mockIpcMain = {
  handle: jest.fn() as jest.MockedFunction<(...args: unknown[]) => void>,
}

const updateAudioConfig = jest.fn(async () => {}) as jest.MockedFunction<
  (updates: Record<string, unknown>) => Promise<void>
>
const getAudioConfig = jest.fn()
const disableAudio = jest.fn(async () => {})
const enableAudio = jest.fn<() => Promise<IpcSuccessResult | IpcErrorResult>>(async () => ({
  success: true,
}))
const getIsAudioEnabled = jest.fn()
const updateLiveAudioConfig = jest.fn()

const setMotionEnabledGlobal = jest.fn()
const setActiveYargMotionCueRef = jest.fn()
const setActiveRb3MotionCueRef = jest.fn()
const setActiveAudioMotionCueRef = jest.fn()
const getAudioGameModeConfig = jest.fn()
const setAudioGameModeConfig = jest.fn<(config: unknown) => Promise<void>>(async () => {})

const mockConfig = {
  getAudioConfig,
  updateAudioConfig,
  setPreference: jest.fn(async () => {}),
  updatePreferences: jest.fn(async () => {}),
  updateCueDomain: jest.fn(async () => {}),
}

const mockControllerManager = withCollaboratorGetters({
  getConfig: jest.fn(() => mockConfig),
  getIsAudioEnabled,
  disableAudio,
  enableAudio,
  setMotionEnabledGlobal,
  setActiveYargMotionCueRef,
  setActiveRb3MotionCueRef,
  getListenerLifecycle: () => ({
    audio: {
      getAudioCueOptions: jest.fn(),
      getActiveAudioCueType: jest.fn(),
      getActiveSecondaryCueType: jest.fn(),
      setActiveAudioCueType: jest.fn(),
      getAudioGameModeConfig,
      setAudioGameModeConfig,
      setActiveAudioMotionCueRef,
      updateAudioConfig: updateLiveAudioConfig,
      setBroadcastAudioMirror: jest.fn(),
    },
    yargRb3: {
      getRb3Mode: jest.fn(),
      getRb3ProcessorStats: jest.fn(),
    },
  }),
})

jest.mock('electron', () => ({
  get ipcMain() {
    return mockIpcMain
  },
}))

jest.mock('../../utils/windowUtils', () => ({
  sendToAllWindows: jest.fn(),
}))

jest.mock('../../../photonics-dmx/cues/registries/CueRegistry', () => ({
  CueRegistry: {
    getInstance: jest.fn().mockReturnValue({
      getRegisteredMotionGroupIds: jest.fn().mockReturnValue([]),
      setEnabledMotionGroups: jest.fn(),
      setDisabledMotionCues: jest.fn(),
      setStageKitPriority: jest.fn(),
      clearConsistencyTracking: jest.fn(),
    }),
  },
}))

function getHandler(channel: string) {
  const calls = mockIpcMain.handle.mock.calls
  for (let i = calls.length - 1; i >= 0; i--) {
    if (calls[i][0] === channel) {
      return calledFromRenderer(calls[i][1] as (e: unknown, d: unknown) => Promise<unknown>)
    }
  }
  throw new Error(`no handler for ${channel}`)
}

type SaveResult = { success: boolean; error?: string; warning?: string }

/**
 * The handler reads the config twice: the stored value before the write, then the merged value
 * it broadcasts and hot-updates with. `stored` stands in for both unless `merged` is given.
 */
function stubStoredConfig(stored: Record<string, unknown>, merged?: Record<string, unknown>) {
  getAudioConfig.mockReset()
  getAudioConfig.mockReturnValueOnce(stored).mockReturnValue(merged ?? stored)
}

beforeEach(() => {
  jest.clearAllMocks()
  registerAudioMotionConfigHandlers(mockIpcMain as never, mockControllerManager as never)
})

describe('SAVE_AUDIO_CONFIG', () => {
  beforeEach(() => {
    // clearAllMocks does not drain a mockReturnValueOnce queue, so reset the sequence outright
    // and let each test declare the stored config it needs.
    stubStoredConfig({ deviceId: 'mic-1' }, { deviceId: undefined })
    getIsAudioEnabled.mockReturnValue(true)
    updateAudioConfig.mockResolvedValue(undefined)
    disableAudio.mockResolvedValue(undefined)
    enableAudio.mockResolvedValue({ success: true })
  })

  it('restarts capture when clearing to the system default device', async () => {
    const handler = getHandler(CONFIG.SAVE_AUDIO_CONFIG)
    const result = (await handler(null, { deviceId: undefined })) as SaveResult

    expect(result.success).toBe(true)
    expect(updateAudioConfig).toHaveBeenCalledWith({ deviceId: undefined })
    expect(disableAudio).toHaveBeenCalled()
    expect(enableAudio).toHaveBeenCalled()
    expect(updateLiveAudioConfig).not.toHaveBeenCalled()
    expect(sendToAllWindows).toHaveBeenCalledWith(
      RENDERER_RECEIVE.AUDIO_CONFIG_UPDATE,
      expect.objectContaining({ deviceId: undefined }),
    )
  })

  it('restarts capture when moving between named devices', async () => {
    stubStoredConfig({ deviceId: 'mic-1' }, { deviceId: 'mic-2' })

    const handler = getHandler(CONFIG.SAVE_AUDIO_CONFIG)
    const result = (await handler(null, { deviceId: 'mic-2' })) as SaveResult

    expect(result.success).toBe(true)
    expect(updateAudioConfig).toHaveBeenCalledWith({ deviceId: 'mic-2' })
    expect(disableAudio).toHaveBeenCalled()
    expect(enableAudio).toHaveBeenCalled()
    expect(updateLiveAudioConfig).not.toHaveBeenCalled()
  })

  it('does not restart when the device is already the system default', async () => {
    stubStoredConfig({ deviceId: undefined })

    const handler = getHandler(CONFIG.SAVE_AUDIO_CONFIG)
    const result = (await handler(null, { deviceId: undefined })) as SaveResult

    expect(result.success).toBe(true)
    expect(disableAudio).not.toHaveBeenCalled()
    expect(enableAudio).not.toHaveBeenCalled()
  })

  it('hot-updates the live config with the merged values when deviceId is unchanged', async () => {
    stubStoredConfig({ deviceId: 'mic-1', sensitivity: 2.5 }, { deviceId: 'mic-1', sensitivity: 3 })

    const handler = getHandler(CONFIG.SAVE_AUDIO_CONFIG)
    const result = (await handler(null, { sensitivity: 3 })) as SaveResult

    expect(result.success).toBe(true)
    expect(disableAudio).not.toHaveBeenCalled()
    expect(enableAudio).not.toHaveBeenCalled()
    expect(updateLiveAudioConfig).toHaveBeenCalledWith({ deviceId: 'mic-1', sensitivity: 3 })
  })

  it('hands the controller the config without restarting capture while audio is off', async () => {
    getIsAudioEnabled.mockReturnValue(false)
    stubStoredConfig({ deviceId: 'mic-1' }, { deviceId: 'mic-2' })

    const handler = getHandler(CONFIG.SAVE_AUDIO_CONFIG)
    const result = (await handler(null, { deviceId: 'mic-2' })) as SaveResult

    expect(result.success).toBe(true)
    expect(updateAudioConfig).toHaveBeenCalledWith({ deviceId: 'mic-2' })
    expect(sendToAllWindows).toHaveBeenCalledWith(
      RENDERER_RECEIVE.AUDIO_CONFIG_UPDATE,
      expect.objectContaining({ deviceId: 'mic-2' }),
    )
    expect(disableAudio).not.toHaveBeenCalled()
    expect(enableAudio).not.toHaveBeenCalled()
    expect(updateLiveAudioConfig).toHaveBeenCalledWith({ deviceId: 'mic-2' })
  })

  it('reports a warning when the device saves but capture fails to restart', async () => {
    stubStoredConfig({ deviceId: 'mic-1' }, { deviceId: 'mic-2' })
    enableAudio.mockRejectedValueOnce(new Error('device busy') as never)

    const handler = getHandler(CONFIG.SAVE_AUDIO_CONFIG)
    const result = (await handler(null, { deviceId: 'mic-2' })) as SaveResult

    // Persistence succeeded, so the selection stands and the renderer keeps it.
    expect(result.success).toBe(true)
    expect(result.warning).toContain('device busy')
    expect(updateAudioConfig).toHaveBeenCalledWith({ deviceId: 'mic-2' })
  })

  it('answers a landed save as saved and names the failure when enabling audio fails', async () => {
    stubStoredConfig({ deviceId: 'mic-1' })
    getIsAudioEnabled.mockReturnValue(false)
    enableAudio.mockRejectedValueOnce(new Error('controllers held failed'))

    const handler = getHandler(CONFIG.SAVE_AUDIO_CONFIG)
    const result = await handler(null, { enabled: true })

    expect(result).toEqual({ success: true, applyError: 'controllers held failed' })
    expect(updateAudioConfig).toHaveBeenCalledWith({ enabled: true })
  })

  it('answers a landed save as saved and names why audio refused to start', async () => {
    stubStoredConfig({ deviceId: 'mic-1' })
    getIsAudioEnabled.mockReturnValue(false)
    enableAudio.mockResolvedValueOnce({ success: false, error: 'no rig is active' })

    const result = await getHandler(CONFIG.SAVE_AUDIO_CONFIG)(null, { enabled: true })

    expect(result).toEqual({ success: true, applyError: 'no rig is active' })
  })

  it('answers a landed save as saved and names the failure when the live update throws', async () => {
    stubStoredConfig({ deviceId: 'mic-1' })
    updateLiveAudioConfig.mockImplementationOnce(() => {
      throw new Error('processor gone')
    })

    const handler = getHandler(CONFIG.SAVE_AUDIO_CONFIG)
    const result = await handler(null, { sensitivity: 5 })

    expect(result).toEqual({ success: true, applyError: 'processor gone' })
    expect(updateAudioConfig).toHaveBeenCalledWith({ sensitivity: 5 })
  })

  it('rejects an invalid payload without persisting', async () => {
    const handler = getHandler(CONFIG.SAVE_AUDIO_CONFIG)
    const result = (await handler(null, { sensitivity: 99 })) as SaveResult

    expect(result.success).toBe(false)
    expect(result.error).toBeDefined()
    expect(updateAudioConfig).not.toHaveBeenCalled()
    expect(sendToAllWindows).not.toHaveBeenCalled()
  })

  it('rejects an empty device id', async () => {
    const handler = getHandler(CONFIG.SAVE_AUDIO_CONFIG)
    const result = (await handler(null, { deviceId: '' })) as SaveResult

    expect(result.success).toBe(false)
    expect(updateAudioConfig).not.toHaveBeenCalled()
  })

  it('routes the enabled flag to the audio lifecycle', async () => {
    stubStoredConfig({ deviceId: 'mic-1' })

    const handler = getHandler(CONFIG.SAVE_AUDIO_CONFIG)
    await handler(null, { enabled: false })
    expect(disableAudio).toHaveBeenCalled()

    jest.clearAllMocks()
    stubStoredConfig({ deviceId: 'mic-1' })
    getIsAudioEnabled.mockReturnValue(true)
    await handler(null, { enabled: true })
    expect(enableAudio).toHaveBeenCalled()
  })
})

describe('SET_AUDIO_ENABLED', () => {
  it('answers the refusal of an audio start', async () => {
    const refusal = { success: false, error: 'No rig is active, so it cannot start.' }
    enableAudio.mockResolvedValueOnce(refusal)

    expect(await getHandler(CONFIG.SET_AUDIO_ENABLED)(null, true)).toEqual(refusal)
  })
})

describe('SET_AUDIO_GAME_MODE', () => {
  beforeEach(() => {
    getAudioGameModeConfig.mockReturnValue({ enabled: true, cueDurationMin: 5, cueDurationMax: 20 })
  })

  it.each([{ cueDurationMin: 0.001 }, { cueDurationMax: 601 }, { cueDurationMin: 0 }])(
    'refuses the duration in %o without storing it',
    async (updates) => {
      const result = await getHandler(CONFIG.SET_AUDIO_GAME_MODE)(null, updates)

      expect(result).toEqual(expect.objectContaining({ success: false }))
      expect(setAudioGameModeConfig).not.toHaveBeenCalled()
    },
  )

  it('stores a duration range at the ends of 1-600 s', async () => {
    const updates = { cueDurationMin: 1, cueDurationMax: 600 }

    const result = await getHandler(CONFIG.SET_AUDIO_GAME_MODE)(null, updates)

    expect(result).toEqual(expect.objectContaining({ success: true }))
    expect(setAudioGameModeConfig).toHaveBeenCalledWith({ enabled: true, ...updates })
  })
})

describe('settings that are written and then applied', () => {
  it.each([
    [CONFIG.SET_MOTION_ENABLED, false, setMotionEnabledGlobal],
    [CONFIG.SET_ACTIVE_YARG_MOTION_CUE, { groupId: 'g', cueId: 'c' }, setActiveYargMotionCueRef],
    [CONFIG.SET_ACTIVE_RB3_MOTION_CUE, { groupId: 'g', cueId: 'c' }, setActiveRb3MotionCueRef],
    [CONFIG.SET_ACTIVE_AUDIO_MOTION_CUE, { groupId: 'g', cueId: 'c' }, setActiveAudioMotionCueRef],
  ])(
    '%s answers a landed write as saved when applying it throws',
    async (channel, value, apply) => {
      apply.mockImplementationOnce(() => {
        throw new Error('chains gone')
      })

      expect(await getHandler(channel)(null, value)).toEqual({
        success: true,
        applyError: 'chains gone',
      })
    },
  )

  it('set-stage-kit-priority answers a landed write as saved when applying it throws', async () => {
    const registry = CueRegistry.getInstance()
    jest.mocked(registry.setStageKitPriority).mockImplementationOnce(() => {
      throw new Error('registry gone')
    })

    expect(await getHandler(CONFIG.SET_STAGE_KIT_PRIORITY)(null, 'never')).toEqual({
      success: true,
      applyError: 'registry gone',
    })
    expect(mockConfig.updatePreferences).toHaveBeenCalledTimes(1)
  })
})
