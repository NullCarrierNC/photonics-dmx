import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import { accessoryKeyEdge, saveAccessoryList, testAccessory } from '../../ipc/accessory-handlers'
import { smokeMachine } from '../../../photonics-dmx/tests/helpers/accessories'
import type { DmxAccessory } from '../../../photonics-dmx/types/accessories'
import {
  DEFAULT_PREFERENCES,
  type AppPreferences,
} from '../../../services/configuration/configurationDefaults'

const sendToAllWindows = jest.fn()
jest.mock('../../utils/windowUtils', () => ({
  sendToAllWindows: (channel: string, payload: unknown) => sendToAllWindows(channel, payload),
}))

function setup(prefs: Partial<AppPreferences> = {}) {
  const saveAccessories = jest.fn(async (_accessories: DmxAccessory[]) => {})
  const setAccessories = jest.fn((_accessories: readonly DmxAccessory[]) => {})
  const host = {
    getConfig: () => ({
      getAccessories: () => [],
      saveAccessories,
      getAllPreferences: () => ({ ...DEFAULT_PREFERENCES, ...prefs }),
    }),
    setAccessories,
    getAccessoryRuntime: () => ({
      getStates: () => [],
      test: () => ({ success: true as const }),
      keyEdge: () => {},
    }),
  }
  return {
    save: (data: unknown) => saveAccessoryList(host, data),
    saveAccessories,
    setAccessories,
  }
}

beforeEach(() => {
  sendToAllWindows.mockClear()
})

describe('saveAccessoryList', () => {
  it('saves a valid list, applies it and tells every window', async () => {
    const { save, saveAccessories, setAccessories } = setup()

    expect(await save([smokeMachine()])).toEqual({ success: true })

    expect(saveAccessories).toHaveBeenCalledWith([smokeMachine()])
    expect(setAccessories).toHaveBeenCalledWith([smokeMachine()])
    expect(sendToAllWindows).toHaveBeenCalledWith(RENDERER_RECEIVE.ACCESSORIES_CHANGED, [
      smokeMachine(),
    ])
  })

  it('refuses a malformed list and saves nothing', async () => {
    const { save, saveAccessories } = setup()

    const result = await save([{ ...smokeMachine(), channels: [] }])

    expect(result).toEqual({
      success: false,
      error: 'accessories[0].channels must hold at least one channel',
    })
    expect(saveAccessories).not.toHaveBeenCalled()
    expect(sendToAllWindows).not.toHaveBeenCalled()
  })
})

describe('saveAccessoryList against the blackout key', () => {
  const shiftBacktick = smokeMachine({
    triggers: [
      {
        type: 'key',
        binding: { code: 'Backquote', ctrl: false, alt: false, shift: true, meta: false },
        mode: 'one-shot',
        scope: 'focused',
      },
    ],
  })

  it('refuses an accessory keyed on the blackout backtick', async () => {
    const { save, saveAccessories } = setup({
      blackoutShortcutKey: 'backquote',
      blackoutShortcutScope: 'focused',
    })

    const result = await save([shiftBacktick])

    expect(result).toEqual({
      success: false,
      error: 'accessories[0].triggers[0].binding Backquote is the blackout key',
    })
    expect(saveAccessories).not.toHaveBeenCalled()
  })

  it('saves the same key while blackout is on Escape', async () => {
    const { save } = setup({ blackoutShortcutKey: 'escape' })

    expect(await save([shiftBacktick])).toEqual({ success: true })
  })
})

describe('testAccessory', () => {
  const runtime = {
    getStates: () => [],
    test: jest.fn((_id: string) => ({ success: true as const })),
    keyEdge: jest.fn(),
  }
  const host = { getAccessoryRuntime: () => runtime }

  it('fires the named accessory', () => {
    expect(testAccessory(host, { id: 'smoke-1' })).toEqual({ success: true })
    expect(runtime.test).toHaveBeenCalledWith('smoke-1')
  })

  it('refuses a payload that names no accessory', () => {
    expect(testAccessory(host, { id: '' })).toEqual({
      success: false,
      error: 'Test accessory payload must name an accessory',
    })
  })
})

describe('accessoryKeyEdge', () => {
  const keyEdge = jest.fn((_id: string, _trigger: number, _edge: 'down' | 'up') => {})
  const host = {
    getAccessoryRuntime: () => ({
      getStates: () => [],
      test: () => ({ success: true as const }),
      keyEdge,
    }),
  }

  it('hands a press to the runtime', () => {
    expect(accessoryKeyEdge(host, { id: 'smoke-1', trigger: 0, edge: 'down' })).toEqual({
      success: true,
    })
    expect(keyEdge).toHaveBeenCalledWith('smoke-1', 0, 'down')
  })

  it('refuses a malformed edge', () => {
    expect(accessoryKeyEdge(host, { id: 'smoke-1', trigger: 0.5, edge: 'down' })).toEqual({
      success: false,
      error: 'Accessory key edge payload is malformed',
    })
  })
})
