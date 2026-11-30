/**
 * IPC tests for the RB3 motion preference channels (probability, min-hold, switch-timer duration),
 * the RB3 lighting switch timer, and the minimum hold of each motion domain.
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { LIGHT } from '../../../shared/ipcChannels'

const mockIpcMain = {
  handle: jest.fn() as jest.MockedFunction<any>,
  on: jest.fn() as jest.MockedFunction<any>,
}

const rb3Motion: {
  probabilityPercent: number
  minimumHoldMs: number
  cueDurationMin: number
  cueDurationMax: number
} = { probabilityPercent: 50, minimumHoldMs: 5000, cueDurationMin: 5, cueDurationMax: 20 }

const rb3: { cueDurationMin?: number; cueDurationMax?: number } = {}

const yargMotion: { minimumHoldMs?: number } = {}
const audioMotion: { minimumHoldMs?: number } = {}

const domains: Record<string, Record<string, unknown>> = { rb3, rb3Motion, yargMotion, audioMotion }

const mockConfig = {
  getPreference: jest.fn().mockImplementation((key: unknown) => {
    if (key === 'cueDomains') return domains
    return undefined
  }),
  updateCueDomain: jest.fn(async (domain: string, patch: Record<string, unknown>) => {
    Object.assign(domains[domain]!, patch)
  }) as jest.MockedFunction<(domain: string, patch: Record<string, unknown>) => Promise<void>>,
  setMotionCueMinimumHoldMs: jest.fn(async (domain: string, ms: number) => {
    Object.assign(domains[domain]!, { minimumHoldMs: Math.round(ms) })
  }) as jest.MockedFunction<(domain: string, ms: number) => Promise<void>>,
}

const mockControllerManager = {
  getConfig: jest.fn().mockReturnValue(mockConfig),
}

jest.mock('electron', () => ({ ipcMain: mockIpcMain }))
jest.mock('../../../photonics-dmx/cues/registries/CueRegistry', () => ({
  CueRegistry: { getInstance: jest.fn().mockReturnValue({}) },
}))

import { setupCueSelectionPrefsHandlers } from '../../ipc/cue-selection-prefs-handlers'
import { calledFromRenderer } from '../helpers/rendererEvent'

function captureHandlers(): Map<string, (event: unknown, ...args: any[]) => Promise<any>> {
  const handlers = new Map<string, (event: unknown, ...args: any[]) => Promise<any>>()
  mockIpcMain.handle.mockImplementation((channel: string, handler: any) => {
    handlers.set(channel, calledFromRenderer(handler))
  })
  return handlers
}

describe('RB3 motion preference IPC', () => {
  let handlers: Map<string, (event: unknown, ...args: any[]) => Promise<any>>

  beforeEach(() => {
    jest.clearAllMocks()
    Object.assign(rb3Motion, {
      probabilityPercent: 50,
      minimumHoldMs: 5000,
      cueDurationMin: 5,
      cueDurationMax: 20,
    })
    for (const key of Object.keys(rb3) as Array<keyof typeof rb3>) delete rb3[key]
    handlers = captureHandlers()
    setupCueSelectionPrefsHandlers(mockIpcMain as never, mockControllerManager as never)
  })

  it('round-trips the RB3 motion probability', async () => {
    const set = await handlers.get(LIGHT.SET_RB3_MOTION_CUE_PROBABILITY_PERCENT)!({}, 80)
    expect(set).toEqual({ success: true, percent: 80 })
    expect(mockConfig.updateCueDomain).toHaveBeenCalledWith('rb3Motion', { probabilityPercent: 80 })
    const get = await handlers.get(LIGHT.GET_RB3_MOTION_CUE_PROBABILITY_PERCENT)!({})
    expect(get).toEqual({ success: true, percent: 80 })
  })

  it('rejects an out-of-range probability', async () => {
    const res = await handlers.get(LIGHT.SET_RB3_MOTION_CUE_PROBABILITY_PERCENT)!({}, 150)
    expect(res).toMatchObject({ success: false })
    expect(mockConfig.updateCueDomain).not.toHaveBeenCalled()
  })

  it('round-trips the RB3 motion min-hold', async () => {
    const set = await handlers.get(LIGHT.SET_RB3_MOTION_CUE_MIN_HOLD_MS)!({}, 8000)
    expect(set).toEqual({ success: true, minHoldMs: 8000 })
    expect(mockConfig.setMotionCueMinimumHoldMs).toHaveBeenCalledWith('rb3Motion', 8000)
  })

  it('stores the switch-timer duration and orders min/max', async () => {
    // Pass an inverted range; the handler must store it ordered so the countdown never inverts.
    const res = await handlers.get(LIGHT.SET_RB3_MOTION_CUE_DURATION)!({}, { min: 30, max: 10 })
    expect(res).toEqual({ success: true, min: 10, max: 30 })
    expect(mockConfig.updateCueDomain).toHaveBeenCalledWith('rb3Motion', {
      cueDurationMin: 10,
      cueDurationMax: 30,
    })
    const get = await handlers.get(LIGHT.GET_RB3_MOTION_CUE_DURATION)!({})
    expect(get).toEqual({ success: true, min: 10, max: 30 })
  })

  it('refuses a switch-timer range with a bound that is not a number', async () => {
    const res = await handlers.get(LIGHT.SET_RB3_MOTION_CUE_DURATION)!({}, { min: null, max: 10 })
    expect(res).toMatchObject({ success: false })
    expect(mockConfig.updateCueDomain).not.toHaveBeenCalled()
  })

  it.each([
    { min: 0, max: 20 },
    { min: 5, max: 0 },
    { min: -1, max: 20 },
    { min: 0.001, max: 0.001 },
    { min: 0.5, max: 20 },
    { min: 5, max: 601 },
  ])('rejects a switch-timer range with a bound outside 1-600 s: %o', async (range) => {
    const res = await handlers.get(LIGHT.SET_RB3_MOTION_CUE_DURATION)!({}, range)
    expect(res).toMatchObject({ success: false })
    expect(mockConfig.updateCueDomain).not.toHaveBeenCalled()
  })
})

describe('RB3 lighting switch timer IPC', () => {
  let handlers: ReturnType<typeof captureHandlers>

  beforeEach(() => {
    jest.clearAllMocks()
    Object.assign(rb3Motion, { cueDurationMin: 30, cueDurationMax: 90 })
    for (const key of Object.keys(rb3) as Array<keyof typeof rb3>) delete rb3[key]
    handlers = captureHandlers()
    setupCueSelectionPrefsHandlers(mockIpcMain as never, mockControllerManager as never)
  })

  it('reads the default range when the lighting domain stores none', async () => {
    const get = await handlers.get(LIGHT.GET_RB3_LIGHTING_SWITCH_TIMER)!({})
    expect(get).toEqual({ success: true, min: 5, max: 20 })
  })

  it('stores the range on the lighting domain, ordered, and leaves the motion range', async () => {
    const res = await handlers.get(LIGHT.SET_RB3_LIGHTING_SWITCH_TIMER)!({}, { min: 40, max: 8 })
    expect(res).toEqual({ success: true, min: 8, max: 40 })
    expect(mockConfig.updateCueDomain).toHaveBeenCalledTimes(1)
    expect(mockConfig.updateCueDomain).toHaveBeenCalledWith('rb3', {
      cueDurationMin: 8,
      cueDurationMax: 40,
    })
    const lighting = await handlers.get(LIGHT.GET_RB3_LIGHTING_SWITCH_TIMER)!({})
    expect(lighting).toEqual({ success: true, min: 8, max: 40 })
    const motion = await handlers.get(LIGHT.GET_RB3_MOTION_CUE_DURATION)!({})
    expect(motion).toEqual({ success: true, min: 30, max: 90 })
  })

  it('leaves the lighting range when the motion range is set', async () => {
    await handlers.get(LIGHT.SET_RB3_MOTION_CUE_DURATION)!({}, { min: 2, max: 4 })
    expect(mockConfig.updateCueDomain).toHaveBeenCalledWith('rb3Motion', {
      cueDurationMin: 2,
      cueDurationMax: 4,
    })
    const lighting = await handlers.get(LIGHT.GET_RB3_LIGHTING_SWITCH_TIMER)!({})
    expect(lighting).toEqual({ success: true, min: 5, max: 20 })
  })

  it.each([
    { min: 0, max: 20 },
    { min: 5, max: 601 },
    { min: 0.5, max: 20 },
    { min: null, max: 10 },
    { min: '5', max: 20 },
  ])('rejects a lighting range with a bound that is not 1-600 s: %o', async (range) => {
    const res = await handlers.get(LIGHT.SET_RB3_LIGHTING_SWITCH_TIMER)!({}, range)
    expect(res).toMatchObject({ success: false })
    expect(mockConfig.updateCueDomain).not.toHaveBeenCalled()
  })

  it('refuses a lighting range that is not an object', async () => {
    const res = await handlers.get(LIGHT.SET_RB3_LIGHTING_SWITCH_TIMER)!({}, 'fast')
    expect(res).toMatchObject({ success: false })
    expect(mockConfig.updateCueDomain).not.toHaveBeenCalled()
  })
})

describe('motion minimum hold IPC', () => {
  let handlers: ReturnType<typeof captureHandlers>

  const HOLDS = [
    ['yargMotion', LIGHT.SET_MOTION_CUE_MIN_HOLD_MS, LIGHT.GET_MOTION_CUE_MIN_HOLD_MS],
    ['audioMotion', LIGHT.SET_AUDIO_MOTION_CUE_MIN_HOLD_MS, LIGHT.GET_AUDIO_MOTION_CUE_MIN_HOLD_MS],
    ['rb3Motion', LIGHT.SET_RB3_MOTION_CUE_MIN_HOLD_MS, LIGHT.GET_RB3_MOTION_CUE_MIN_HOLD_MS],
  ] as const

  beforeEach(() => {
    jest.clearAllMocks()
    yargMotion.minimumHoldMs = 5000
    audioMotion.minimumHoldMs = 5000
    rb3Motion.minimumHoldMs = 5000
    handlers = captureHandlers()
    setupCueSelectionPrefsHandlers(mockIpcMain as never, mockControllerManager as never)
  })

  it.each(HOLDS)('stores the %s hold on that domain alone', async (domain, set, get) => {
    const res = await handlers.get(set)!({}, 7300)

    expect(res).toEqual({ success: true, minHoldMs: 7300 })
    expect(mockConfig.setMotionCueMinimumHoldMs).toHaveBeenCalledTimes(1)
    expect(mockConfig.setMotionCueMinimumHoldMs).toHaveBeenCalledWith(domain, 7300)
    expect(await handlers.get(get)!({})).toEqual({ success: true, minHoldMs: 7300 })
    for (const [other, , otherGet] of HOLDS) {
      if (other === domain) continue
      expect(await handlers.get(otherGet)!({})).toEqual({ success: true, minHoldMs: 5000 })
    }
  })

  it('leaves the audio hold alone when the YARG hold is set, and the other way round', async () => {
    await handlers.get(LIGHT.SET_MOTION_CUE_MIN_HOLD_MS)!({}, 1200)
    await handlers.get(LIGHT.SET_AUDIO_MOTION_CUE_MIN_HOLD_MS)!({}, 9900)

    expect(yargMotion.minimumHoldMs).toBe(1200)
    expect(audioMotion.minimumHoldMs).toBe(9900)
  })

  it.each(HOLDS)('refuses a %s hold past 600000 ms', async (_domain, set, _get) => {
    const res = await handlers.get(set)!({}, 600001)

    expect(res).toMatchObject({ success: false })
    expect(mockConfig.setMotionCueMinimumHoldMs).not.toHaveBeenCalled()
  })

  it.each(HOLDS)('reads the default hold when %s stores none', async (domain, _set, get) => {
    delete domains[domain]!.minimumHoldMs

    expect(await handlers.get(get)!({})).toEqual({ success: true, minHoldMs: 5000 })
  })
})
