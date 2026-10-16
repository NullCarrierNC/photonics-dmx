/**
 * Config-propagation IPC tests: verifies that SAVE_DMX_RIG, setConsoleFixtureConfig, and
 * DELETE_DMX_RIG trigger the correct controller restart/refresh strategy, and that SAVE_PREFS
 * hot-swaps the publisher settings that must apply without a restart.
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { withCollaboratorGetters } from './managerFacades'
import { ConfigStrobeType } from '../../../photonics-dmx/types'
import { CONFIG } from '../../../shared/ipcChannels'
import { LIGHT, RENDERER_RECEIVE } from '../../../shared/ipcChannels'

// --- Mocks set up before any imports that use them ---

const mockIpcMain = {
  handle: jest.fn() as jest.MockedFunction<any>,
  on: jest.fn() as jest.MockedFunction<any>,
}

// Config object returned by controllerManager.getConfig()
const mockConfig = {
  getDmxRig: jest.fn(),
  saveDmxRig: jest.fn().mockImplementation(() => Promise.resolve()),
  deleteDmxRig: jest.fn().mockImplementation(() => Promise.resolve()),
  getDmxRigs: jest.fn().mockImplementation(() => Promise.resolve([])),
  getLightLibrary: jest.fn().mockReturnValue([]),
  getUserLights: jest.fn().mockReturnValue([]),
  getLightingLayout: jest.fn().mockReturnValue(null),
  getAllPreferences: jest.fn().mockReturnValue({}),
  getPreference: jest.fn().mockReturnValue(undefined),
  updatePreferences: jest.fn().mockImplementation(() => Promise.resolve()),
}

/** Publisher settings SAVE_PREFS applies live rather than through a controller restart. */
const mockPublisher = {
  setOutputRateHz: jest.fn(),
  setWhiteChannelMixMode: jest.fn(),
}

/** The venue stage the preference drives, owned by ControllerManager rather than the publisher. */
const mockVenueFrameProcessor = {
  setVenuePostProcessingEnabled: jest.fn(),
}

const mockMasterOutput = {
  setDimmerPercent: jest.fn(),
  setStrobeOutputEnabled: jest.fn(),
  getSnapshot: jest.fn(() => ({ dimmerPercent: 100, blackout: false, strobeOutputEnabled: true })),
}

const mockControllerManager = withCollaboratorGetters({
  getConfig: jest.fn().mockReturnValue(mockConfig),
  restartControllers: jest.fn().mockImplementation(() => Promise.resolve()),
  setConsoleFixtureConfig: jest.fn().mockImplementation(() => Promise.resolve({ success: true })),
  flushValidationErrors: jest.fn().mockReturnValue([]),
  getIsInitialized: jest.fn().mockReturnValue(true),
  getDmxPublisher: jest.fn().mockReturnValue(mockPublisher),
  getVenueFrameProcessor: jest.fn().mockReturnValue(mockVenueFrameProcessor),
  getMasterOutput: jest.fn().mockReturnValue(mockMasterOutput),
  applyRb3ProcessingMode: jest.fn(async () => {}),
})

const mockSendToAllWindows = jest.fn()

jest.mock('electron', () => ({
  app: { getVersion: jest.fn().mockReturnValue('1.0.0') },
  ipcMain: mockIpcMain,
}))

jest.mock('../../utils/windowUtils', () => ({ sendToAllWindows: mockSendToAllWindows }))

const mockSetBlackoutShortcut = jest.fn()

// These registries are imported inside config-handlers; mock them to avoid side effects
jest.mock('../../../photonics-dmx/cues/registries/CueRegistry', () => ({
  CueRegistry: {
    getInstance: jest.fn().mockReturnValue({
      getRegisteredMotionGroupIds: jest.fn().mockReturnValue([]),
      setEnabledMotionGroups: jest.fn(),
      setDisabledMotionCues: jest.fn(),
    }),
  },
}))
jest.mock('../../../photonics-dmx/cues/registries/AudioCueRegistry', () => ({
  AudioCueRegistry: {
    getInstance: jest.fn().mockReturnValue({
      getRegisteredMotionGroupIds: jest.fn().mockReturnValue([]),
      setEnabledMotionGroups: jest.fn(),
      setDisabledMotionCues: jest.fn(),
    }),
  },
}))
jest.mock('../../../photonics-dmx/helpers/dmxHelpers', () => ({
  setGlobalBrightnessConfig: jest.fn(),
}))

import { setupConfigHandlers } from '../../ipc/config-handlers'
import { setupConsoleHandlers } from '../../ipc/console-handlers'
import { calledFromRenderer } from '../helpers/rendererEvent'

/** Build a minimal valid DmxRig payload for SAVE_DMX_RIG. */
function makeRig(id: string, active: boolean) {
  return {
    id,
    name: 'Test Rig',
    active,
    config: {
      numLights: 0,
      lightLayout: { id: 'two-rows', label: 'Two Rows (one in front of the other)' },
      strobeType: ConfigStrobeType.None,
      frontLights: [],
      backLights: [],
      strobeLights: [],
    },
  }
}

/** Capture all handlers registered via ipcMain.handle into a lookup map. */
function captureHandlers(): Map<string, (event: unknown, ...args: any[]) => Promise<any>> {
  const handlers = new Map<string, (event: unknown, ...args: any[]) => Promise<any>>()
  mockIpcMain.handle.mockImplementation((channel: string, handler: any) => {
    handlers.set(channel, calledFromRenderer(handler))
  })
  mockIpcMain.on.mockImplementation((channel: string, handler: any) => {
    handlers.set(channel, calledFromRenderer(handler))
  })
  return handlers
}

describe('SAVE_DMX_RIG config propagation', () => {
  let handlers: Map<string, (event: unknown, ...args: any[]) => Promise<any>>

  beforeEach(() => {
    jest.clearAllMocks()
    mockConfig.saveDmxRig.mockImplementation(() => Promise.resolve())
    handlers = captureHandlers()
    setupConfigHandlers(mockIpcMain as any, mockControllerManager as any, mockSetBlackoutShortcut)
  })

  it('calls restartControllers when saving an active rig', async () => {
    mockConfig.getDmxRig.mockReturnValue(null) // new rig, no previous state
    const handler = handlers.get(CONFIG.SAVE_DMX_RIG)!
    const rig = makeRig('rig-1', true)
    await handler({}, rig)
    expect(mockControllerManager.restartControllers).toHaveBeenCalledTimes(1)
  })

  it('calls restartControllers when deactivating a previously active rig', async () => {
    // Previous state: active. New state: inactive.
    mockConfig.getDmxRig.mockReturnValue({ active: true })
    const handler = handlers.get(CONFIG.SAVE_DMX_RIG)!
    const rig = makeRig('rig-1', false)
    await handler({}, rig)
    expect(mockControllerManager.restartControllers).toHaveBeenCalledTimes(1)
  })

  it('does not call restartControllers when saving an inactive rig that was never active', async () => {
    mockConfig.getDmxRig.mockReturnValue(null) // no previous state → previously inactive
    const handler = handlers.get(CONFIG.SAVE_DMX_RIG)!
    const rig = makeRig('rig-1', false)
    await handler({}, rig)
    expect(mockControllerManager.restartControllers).not.toHaveBeenCalled()
  })

  it('tells every window the rigs changed, before the restart', async () => {
    mockConfig.getDmxRig.mockReturnValue(null)
    const handler = handlers.get(CONFIG.SAVE_DMX_RIG)!
    await handler({}, makeRig('rig-1', true))
    expect(mockSendToAllWindows).toHaveBeenCalledWith(RENDERER_RECEIVE.DMX_RIGS_CHANGED, undefined)
    expect(mockSendToAllWindows.mock.invocationCallOrder[0]).toBeLessThan(
      mockControllerManager.restartControllers.mock.invocationCallOrder[0],
    )
  })

  it('tells every window the rigs changed when the restart fails', async () => {
    mockConfig.getDmxRig.mockReturnValue(null)
    mockControllerManager.restartControllers.mockImplementationOnce(() =>
      Promise.reject(new Error('teardown failed')),
    )
    const handler = handlers.get(CONFIG.SAVE_DMX_RIG)!
    await handler({}, makeRig('rig-1', true))
    expect(mockSendToAllWindows).toHaveBeenCalledWith(RENDERER_RECEIVE.DMX_RIGS_CHANGED, undefined)
  })

  it('returns { success: true } on a valid save', async () => {
    mockConfig.getDmxRig.mockReturnValue(null)
    const handler = handlers.get(CONFIG.SAVE_DMX_RIG)!
    const result = await handler({}, makeRig('rig-2', false))
    expect(result).toEqual({ success: true })
  })

  it('returns { success: false } for invalid payload', async () => {
    const handler = handlers.get(CONFIG.SAVE_DMX_RIG)!
    const result = await handler({}, { notAValidRig: true })
    expect(result.success).toBe(false)
    expect(mockControllerManager.restartControllers).not.toHaveBeenCalled()
  })
})

describe('setConsoleFixtureConfig propagation', () => {
  let handlers: Map<string, (event: unknown, ...args: any[]) => Promise<any>>

  beforeEach(() => {
    jest.clearAllMocks()
    handlers = captureHandlers()
    setupConsoleHandlers(mockIpcMain as any, mockControllerManager as any)
  })

  it('delegates to setConsoleFixtureConfig on ControllerManager', async () => {
    const handler = handlers.get(LIGHT.CONSOLE_SET_FIXTURE_CONFIG)!
    const payload = {
      rigId: 'rig-1',
      lightId: 'light-1',
      fixtureId: 'fixture-1',
      config: { invertPan: true },
    }
    const result = await handler({}, payload)
    expect(mockControllerManager.setConsoleFixtureConfig).toHaveBeenCalledWith({
      rigId: 'rig-1',
      lightId: 'light-1',
      fixtureId: 'fixture-1',
      config: { invertPan: true },
    })
    expect(result).toEqual({ success: true })
  })

  it('returns { success: false } for invalid payload', async () => {
    const handler = handlers.get(LIGHT.CONSOLE_SET_FIXTURE_CONFIG)!
    const result = await handler({}, { missingFields: true })
    expect(result.success).toBe(false)
    expect(mockControllerManager.setConsoleFixtureConfig).not.toHaveBeenCalled()
  })
})

describe('DELETE_DMX_RIG propagation', () => {
  let handlers: Map<string, (event: unknown, ...args: any[]) => Promise<any>>

  beforeEach(() => {
    jest.clearAllMocks()
    mockConfig.deleteDmxRig.mockImplementation(() => Promise.resolve())
    handlers = captureHandlers()
    setupConfigHandlers(mockIpcMain as any, mockControllerManager as any, mockSetBlackoutShortcut)
  })

  it('calls restartControllers when deleting an active rig', async () => {
    mockConfig.getDmxRig.mockReturnValue({ active: true })
    const handler = handlers.get(CONFIG.DELETE_DMX_RIG)!
    await handler({}, 'rig-1')
    expect(mockControllerManager.restartControllers).toHaveBeenCalledTimes(1)
  })

  it('does not call restartControllers when deleting an inactive rig', async () => {
    mockConfig.getDmxRig.mockReturnValue({ active: false })
    const handler = handlers.get(CONFIG.DELETE_DMX_RIG)!
    await handler({}, 'rig-1')
    expect(mockControllerManager.restartControllers).not.toHaveBeenCalled()
  })

  it('tells every window the rigs changed', async () => {
    mockConfig.getDmxRig.mockReturnValue({ active: false })
    const handler = handlers.get(CONFIG.DELETE_DMX_RIG)!
    await handler({}, 'rig-1')
    expect(mockSendToAllWindows).toHaveBeenCalledWith(RENDERER_RECEIVE.DMX_RIGS_CHANGED, undefined)
  })

  it('returns { success: true } on a valid delete', async () => {
    mockConfig.getDmxRig.mockReturnValue(null)
    const handler = handlers.get(CONFIG.DELETE_DMX_RIG)!
    const result = await handler({}, 'rig-1')
    expect(result).toEqual({ success: true })
  })
})

describe('SAVE_PREFS publisher hot-swap', () => {
  let handlers: Map<string, (event: unknown, ...args: any[]) => Promise<any>>

  beforeEach(() => {
    jest.clearAllMocks()
    mockControllerManager.getDmxPublisher.mockReturnValue(mockPublisher)
    handlers = captureHandlers()
    setupConfigHandlers(mockIpcMain as any, mockControllerManager as any, mockSetBlackoutShortcut)
  })

  it('persists a White Channel Mix Mode change and applies it without a restart', async () => {
    const result = await handlers.get(CONFIG.SAVE_PREFS)!(
      {},
      {
        whiteChannelMixMode: 'always-rgbw',
      },
    )

    expect(result).toEqual({ success: true })
    expect(mockConfig.updatePreferences).toHaveBeenCalledWith({
      whiteChannelMixMode: 'always-rgbw',
    })
    expect(mockPublisher.setWhiteChannelMixMode).toHaveBeenCalledWith('always-rgbw')
    expect(mockControllerManager.restartControllers).not.toHaveBeenCalled()
  })

  it('answers a landed save as saved and names the failure when applying it throws', async () => {
    mockPublisher.setWhiteChannelMixMode.mockImplementationOnce(() => {
      throw new Error('publisher gone')
    })

    const result = await handlers.get(CONFIG.SAVE_PREFS)!(
      {},
      { whiteChannelMixMode: 'always-rgbw', globalDmxPublishingRateHz: 30 },
    )

    expect(result).toEqual({ success: true, applyError: 'publisher gone' })
    expect(mockConfig.updatePreferences).toHaveBeenCalledTimes(1)
    expect(mockPublisher.setOutputRateHz).toHaveBeenCalledWith(30)
  })

  it('rejects an unknown mode without persisting or applying it', async () => {
    const result = await handlers.get(CONFIG.SAVE_PREFS)!({}, { whiteChannelMixMode: 'rgbw' })

    expect(result.success).toBe(false)
    expect(mockConfig.updatePreferences).not.toHaveBeenCalled()
    expect(mockPublisher.setWhiteChannelMixMode).not.toHaveBeenCalled()
  })

  it('leaves the mode alone when the payload does not carry it', async () => {
    const result = await handlers.get(CONFIG.SAVE_PREFS)!({}, { leftMenuCollapsed: true })

    expect(result).toEqual({ success: true })
    expect(mockPublisher.setWhiteChannelMixMode).not.toHaveBeenCalled()
    expect(mockVenueFrameProcessor.setVenuePostProcessingEnabled).not.toHaveBeenCalled()
  })

  it('applies an RB3 processing mode change to the running session', async () => {
    const result = await handlers.get(CONFIG.SAVE_PREFS)!(
      {},
      { rb3Prefs: { processingMode: 'cue' } },
    )

    expect(result).toEqual({ success: true })
    expect(mockControllerManager.applyRb3ProcessingMode).toHaveBeenCalledTimes(1)
    expect(mockControllerManager.restartControllers).not.toHaveBeenCalled()
  })

  it('persists a venue post-processing change and applies it without a restart', async () => {
    const result = await handlers.get(CONFIG.SAVE_PREFS)!({}, { venuePostProcessingEnabled: false })

    expect(result).toEqual({ success: true })
    expect(mockConfig.updatePreferences).toHaveBeenCalledWith({
      venuePostProcessingEnabled: false,
    })
    expect(mockVenueFrameProcessor.setVenuePostProcessingEnabled).toHaveBeenCalledWith(false)
    expect(mockControllerManager.restartControllers).not.toHaveBeenCalled()
  })

  it('rejects a non-boolean venue post-processing value', async () => {
    const result = await handlers.get(CONFIG.SAVE_PREFS)!({}, { venuePostProcessingEnabled: 'yes' })

    expect(result.success).toBe(false)
    expect(mockConfig.updatePreferences).not.toHaveBeenCalled()
    expect(mockVenueFrameProcessor.setVenuePostProcessingEnabled).not.toHaveBeenCalled()
  })

  it('persists a lag compensation change without restarting anything', async () => {
    // The publisher reads this per frame, so storing it is the whole of applying it. A restart
    // here would drop the running cues for a setting the user is expected to tune mid-song.
    const result = await handlers.get(CONFIG.SAVE_PREFS)!({}, { videoLagCompensationMs: 180 })

    expect(result).toEqual({ success: true })
    expect(mockConfig.updatePreferences).toHaveBeenCalledWith({ videoLagCompensationMs: 180 })
    expect(mockControllerManager.restartControllers).not.toHaveBeenCalled()
  })

  it('refuses a lag compensation that is not a usable number', async () => {
    const result = await handlers.get(CONFIG.SAVE_PREFS)!({}, { videoLagCompensationMs: 'slow' })

    expect(result.success).toBe(false)
    expect(mockConfig.updatePreferences).not.toHaveBeenCalled()
  })

  it('rebinds the blackout shortcut in this process and in every window', async () => {
    mockConfig.getAllPreferences.mockReturnValue({
      blackoutShortcutKey: 'backquote',
      blackoutShortcutScope: 'system-wide',
    })

    const result = await handlers.get(CONFIG.SAVE_PREFS)!({}, { blackoutShortcutKey: 'backquote' })

    expect(result).toEqual({ success: true })
    const binding = { key: 'backquote', scope: 'system-wide' }
    expect(mockSetBlackoutShortcut).toHaveBeenCalledWith(binding)
    expect(mockSendToAllWindows).toHaveBeenCalledWith(
      RENDERER_RECEIVE.BLACKOUT_SHORTCUT_CHANGED,
      binding,
    )
  })

  it('announces the whole binding when only one half was saved', async () => {
    // SAVE_PREFS takes a partial, so a save carrying just the key has to report the stored scope
    // too. A window that missed an earlier change would otherwise be left applying half of this one.
    mockConfig.getAllPreferences.mockReturnValue({
      blackoutShortcutKey: 'escape',
      blackoutShortcutScope: 'system-wide',
    })

    await handlers.get(CONFIG.SAVE_PREFS)!({}, { blackoutShortcutKey: 'escape' })

    expect(mockSendToAllWindows).toHaveBeenCalledWith(RENDERER_RECEIVE.BLACKOUT_SHORTCUT_CHANGED, {
      key: 'escape',
      scope: 'system-wide',
    })
  })

  it('falls back to the defaults when the stored pair is unreadable', async () => {
    mockConfig.getAllPreferences.mockReturnValue({})

    await handlers.get(CONFIG.SAVE_PREFS)!({}, { blackoutShortcutScope: 'focused' })

    expect(mockSetBlackoutShortcut).toHaveBeenCalledWith({ key: 'escape', scope: 'focused' })
  })

  it('leaves the blackout shortcut alone when the payload does not carry it', async () => {
    await handlers.get(CONFIG.SAVE_PREFS)!({}, { leftMenuCollapsed: true })

    expect(mockSetBlackoutShortcut).not.toHaveBeenCalled()
  })

  it('rejects an unknown blackout shortcut value without applying it', async () => {
    const result = await handlers.get(CONFIG.SAVE_PREFS)!({}, { blackoutShortcutKey: 'backtick' })

    expect(result.success).toBe(false)
    expect(mockSetBlackoutShortcut).not.toHaveBeenCalled()
    expect(mockConfig.updatePreferences).not.toHaveBeenCalled()
  })

  it('survives a publisher that has not been built yet', async () => {
    mockControllerManager.getDmxPublisher.mockReturnValue(null)

    const result = await handlers.get(CONFIG.SAVE_PREFS)!(
      {},
      {
        whiteChannelMixMode: 'w-only',
      },
    )

    expect(result).toEqual({ success: true })
    expect(mockConfig.updatePreferences).toHaveBeenCalled()
  })
})
