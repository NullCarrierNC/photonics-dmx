/**
 * SET_CUE_CONSISTENCY_WINDOW reaches every registry that startup applies the window to, so a
 * change made in Preferences takes effect on all of them at once.
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { LIGHT } from '../../../shared/ipcChannels'

const mockIpcMain = {
  handle: jest.fn() as jest.MockedFunction<any>,
  on: jest.fn() as jest.MockedFunction<any>,
}

const yargRegistry = {
  getAllGroups: jest.fn(() => []),
  setEnabledGroups: jest.fn(),
  setCueConsistencyWindow: jest.fn(),
  setCueGroupSelectionMode: jest.fn(),
  setDisabledCues: jest.fn(),
  setStageKitPriority: jest.fn(),
}

const rb3Registry = {
  setCueConsistencyWindow: jest.fn(),
  setCueGroupSelectionMode: jest.fn(),
  setStageKitPriority: jest.fn(),
}

let storedWindow = 10000
let storedLifetime = 0

let rb3SelectionMode: 'oncePerSong' | 'withinSong' = 'withinSong'

const mockConfig = {
  getPreference: jest.fn((key: unknown) =>
    key === 'cueConsistencyWindow'
      ? storedWindow
      : key === 'yargCueMaxLifetimeMs'
        ? storedLifetime
        : {},
  ),
  setPreference: jest.fn(async (key: unknown, value: unknown) => {
    if (typeof value !== 'number') return
    if (key === 'yargCueMaxLifetimeMs') storedLifetime = value
    else storedWindow = value
  }) as jest.MockedFunction<(key: unknown, value: unknown) => Promise<void>>,
  updateCueDomain: jest.fn(async (_domain: string, patch: Record<string, unknown>) => {
    if (patch.selectionMode) rb3SelectionMode = patch.selectionMode as typeof rb3SelectionMode
  }) as jest.MockedFunction<(d: string, p: Record<string, unknown>) => Promise<void>>,
  getCueGroupSelectionMode: jest.fn(() => 'withinSong' as const),
  getRb3CueGroupSelectionMode: jest.fn(() => rb3SelectionMode),
}

const mockControllerManager = { getConfig: jest.fn().mockReturnValue(mockConfig) }

jest.mock('electron', () => ({ ipcMain: mockIpcMain }))
jest.mock('../../../photonics-dmx/cues/registries/CueRegistry', () => ({
  CueRegistry: { getInstance: () => yargRegistry },
}))
jest.mock('../../../photonics-dmx/cues/registries/cueRegistries', () => ({
  getCueRegistry: (domain: string) => (domain === 'rb3' ? rb3Registry : yargRegistry),
}))

import { setupCueSelectionPrefsHandlers } from '../../ipc/cue-selection-prefs-handlers'
import { CUE_CONSISTENCY_WINDOW_MS_MAX } from '../../../shared/cueConsistencyWindow'
import { calledFromRenderer } from '../helpers/rendererEvent'

type Handlers = Map<string, (event: unknown, ...args: any[]) => Promise<any>>

/** Registers the handlers against the mocks, keyed by channel. */
function registerHandlers(): Handlers {
  const handlers: Handlers = new Map()
  mockIpcMain.handle.mockImplementation((channel: string, handler: any) => {
    handlers.set(channel, calledFromRenderer(handler))
  })
  setupCueSelectionPrefsHandlers(mockIpcMain as never, mockControllerManager as never)
  return handlers
}

describe('SET_CUE_CONSISTENCY_WINDOW', () => {
  let handlers: Handlers

  beforeEach(() => {
    jest.clearAllMocks()
    storedWindow = 10000
    rb3SelectionMode = 'withinSong'
    handlers = registerHandlers()
  })

  it('persists the rounded window and applies it to both lighting registries', async () => {
    const result = await handlers.get(LIGHT.SET_CUE_CONSISTENCY_WINDOW)!({}, 4200.6)

    expect(result).toEqual({ success: true, windowMs: 4201 })
    expect(mockConfig.setPreference).toHaveBeenCalledWith('cueConsistencyWindow', 4201)
    expect(yargRegistry.setCueConsistencyWindow).toHaveBeenCalledWith(4201)
    expect(rb3Registry.setCueConsistencyWindow).toHaveBeenCalledWith(4201)
  })

  it('applies nothing when the value is out of range', async () => {
    const result = await handlers.get(LIGHT.SET_CUE_CONSISTENCY_WINDOW)!({}, 900000)

    expect(result.success).toBe(false)
    expect(mockConfig.setPreference).not.toHaveBeenCalled()
    expect(yargRegistry.setCueConsistencyWindow).not.toHaveBeenCalled()
    expect(rb3Registry.setCueConsistencyWindow).not.toHaveBeenCalled()
  })

  it('accepts the settings box ceiling and refuses anything above it', async () => {
    const set = handlers.get(LIGHT.SET_CUE_CONSISTENCY_WINDOW)!

    expect(await set({}, CUE_CONSISTENCY_WINDOW_MS_MAX)).toEqual({
      success: true,
      windowMs: CUE_CONSISTENCY_WINDOW_MS_MAX,
    })
    expect((await set({}, CUE_CONSISTENCY_WINDOW_MS_MAX + 1)).success).toBe(false)
  })

  it('reads the stored window back through the getter', async () => {
    await handlers.get(LIGHT.SET_CUE_CONSISTENCY_WINDOW)!({}, 3000)
    const get = await handlers.get(LIGHT.GET_CUE_CONSISTENCY_WINDOW)!({})
    expect(get).toEqual({ success: true, windowMs: 3000 })
  })
})

describe('RB3 cue group selection mode', () => {
  let handlers: Handlers

  beforeEach(() => {
    jest.clearAllMocks()
    rb3SelectionMode = 'withinSong'
    handlers = registerHandlers()
  })

  it('persists to the rb3 domain and pushes to the RB3 registry, not the YARG one', async () => {
    const result = await handlers.get(LIGHT.SET_RB3_CUE_GROUP_SELECTION_MODE)!({}, 'oncePerSong')

    expect(result).toEqual({ success: true, mode: 'oncePerSong' })
    expect(mockConfig.updateCueDomain).toHaveBeenCalledWith('rb3', {
      selectionMode: 'oncePerSong',
    })
    expect(rb3Registry.setCueGroupSelectionMode).toHaveBeenCalledWith('oncePerSong')
    expect(yargRegistry.setCueGroupSelectionMode).not.toHaveBeenCalled()
  })

  it('reads the stored mode back through the coercing getter', async () => {
    await handlers.get(LIGHT.SET_RB3_CUE_GROUP_SELECTION_MODE)!({}, 'oncePerSong')
    const get = await handlers.get(LIGHT.GET_RB3_CUE_GROUP_SELECTION_MODE)!({})
    expect(get).toEqual({ success: true, mode: 'oncePerSong' })
  })

  it('rejects an unknown mode without persisting or applying it', async () => {
    const result = await handlers.get(LIGHT.SET_RB3_CUE_GROUP_SELECTION_MODE)!({}, 'sometimes')

    expect(result.success).toBe(false)
    expect(mockConfig.updateCueDomain).not.toHaveBeenCalled()
    expect(rb3Registry.setCueGroupSelectionMode).not.toHaveBeenCalled()
  })
})

describe('SET_YARG_CUE_MAX_LIFETIME_MS', () => {
  let handlers: Handlers

  beforeEach(() => {
    jest.clearAllMocks()
    storedLifetime = 0
    handlers = registerHandlers()
  })

  it('persists the rounded lifetime and reads it back', async () => {
    const result = await handlers.get(LIGHT.SET_YARG_CUE_MAX_LIFETIME_MS)!({}, 30000.4)

    expect(result).toEqual({ success: true, lifetimeMs: 30000 })
    expect(mockConfig.setPreference).toHaveBeenCalledWith('yargCueMaxLifetimeMs', 30000)
    expect(await handlers.get(LIGHT.GET_YARG_CUE_MAX_LIFETIME_MS)!({})).toEqual({
      success: true,
      lifetimeMs: 30000,
    })
  })

  it('refuses a lifetime past the maximum', async () => {
    const result = await handlers.get(LIGHT.SET_YARG_CUE_MAX_LIFETIME_MS)!({}, 600001)

    expect(result.success).toBe(false)
    expect(mockConfig.setPreference).not.toHaveBeenCalled()
  })
})
