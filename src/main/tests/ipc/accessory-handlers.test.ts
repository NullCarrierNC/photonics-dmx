import type { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { LIGHT, RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import { saveAccessoryList, setupAccessoryHandlers } from '../../ipc/accessory-handlers'
import { fakeIpcMain, fakePage } from '../helpers/simulationHost'
import { smokeMachine } from '../../../photonics-dmx/tests/helpers/accessories'
import type { AccessoryKeyBinding, DmxAccessory } from '../../../photonics-dmx/types/accessories'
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

describe('the Test button', () => {
  const test = jest.fn(
    (_id: string, _edge: 'down' | 'up'): { success: true } | { success: false; error: string } => ({
      success: true,
    }),
  )

  function pageHoldingTest() {
    test.mockClear()
    test.mockImplementation(() => ({ success: true }))
    const ipc = fakeIpcMain()
    setupAccessoryHandlers(ipc.ipcMain, {
      getConfig: () => ({
        getAccessories: () => [],
        saveAccessories: async () => {},
        getAllPreferences: () => DEFAULT_PREFERENCES,
      }),
      setAccessories: () => {},
      getAccessoryRuntime: () => ({ getStates: () => [], test, keyEdge: () => {} }),
    })
    const send = (data: unknown, from: EventEmitter = ipc.page) =>
      ipc.invokeFrom(from, LIGHT.TEST_ACCESSORY, data)
    return { page: ipc.page, send }
  }

  it('hands a press and a release to the runtime', async () => {
    const { send } = pageHoldingTest()

    expect(await send({ id: 'smoke-1', edge: 'down' })).toEqual({ success: true })
    expect(await send({ id: 'smoke-1', edge: 'up' })).toEqual({ success: true })

    expect(test.mock.calls).toEqual([
      ['smoke-1', 'down'],
      ['smoke-1', 'up'],
    ])
  })

  it('refuses a payload that names no accessory', async () => {
    const { send } = pageHoldingTest()

    expect(await send({ id: '', edge: 'down' })).toEqual({
      success: false,
      error: 'Test accessory payload must name an accessory',
    })
  })

  it('refuses a payload that is neither a press nor a release', async () => {
    const { send } = pageHoldingTest()

    expect(await send({ id: 'smoke-1' })).toEqual({
      success: false,
      error: 'Test accessory payload must be a press or a release',
    })
    expect(test).not.toHaveBeenCalled()
  })

  it.each(['destroyed', 'render-process-gone'])(
    'is released when its page emits %s',
    async (gone) => {
      const { page, send } = pageHoldingTest()
      await send({ id: 'smoke-1', edge: 'down' })

      page.emit(gone)

      expect(test).toHaveBeenLastCalledWith('smoke-1', 'up')
    },
  )

  it('is not released for a press the runtime refused', async () => {
    const { page, send } = pageHoldingTest()
    test.mockImplementation(() => ({ success: false, error: 'Fogger is cooling down.' }))
    await send({ id: 'smoke-1', edge: 'down' })

    page.emit('destroyed')

    expect(test.mock.calls).toEqual([['smoke-1', 'down']])
  })

  it('is released once, by the page that let it go', async () => {
    const { page, send } = pageHoldingTest()
    await send({ id: 'smoke-1', edge: 'down' })
    await send({ id: 'smoke-1', edge: 'up' })

    page.emit('destroyed')

    expect(test.mock.calls.filter(([, edge]) => edge === 'up')).toHaveLength(1)
  })

  it('leaves the test another page holds', async () => {
    const { send } = pageHoldingTest()
    const other = fakePage()
    await send({ id: 'smoke-1', edge: 'down' })
    await send({ id: 'fan-1', edge: 'down' }, other)

    other.emit('destroyed')

    expect(test).toHaveBeenCalledWith('fan-1', 'up')
    expect(test).not.toHaveBeenCalledWith('smoke-1', 'up')
  })
})

describe('an accessory key edge', () => {
  const F9 = { code: 'F9', ctrl: false, alt: false, shift: false, meta: false }
  const keyEdge = jest.fn(
    (_id: string, _trigger: number, _binding: AccessoryKeyBinding, _edge: 'down' | 'up') => {},
  )

  function pageHoldingKeys() {
    keyEdge.mockClear()
    const ipc = fakeIpcMain()
    setupAccessoryHandlers(ipc.ipcMain, {
      getConfig: () => ({
        getAccessories: () => [],
        saveAccessories: async () => {},
        getAllPreferences: () => DEFAULT_PREFERENCES,
      }),
      setAccessories: () => {},
      getAccessoryRuntime: () => ({
        getStates: () => [],
        test: () => ({ success: true }),
        keyEdge,
      }),
    })
    const edge = (from: EventEmitter, id: string, edge: 'down' | 'up', trigger = 0) =>
      ipc.invokeFrom(from, LIGHT.ACCESSORY_KEY_EDGE, { id, trigger, binding: F9, edge })
    const send = (data: unknown) => ipc.invokeFrom(ipc.page, LIGHT.ACCESSORY_KEY_EDGE, data)
    return { page: ipc.page, edge, send }
  }

  it('hands a press to the runtime', async () => {
    const { page, edge } = pageHoldingKeys()

    expect(await edge(page, 'smoke-1', 'down')).toEqual({ success: true })
    expect(keyEdge).toHaveBeenCalledWith('smoke-1', 0, F9, 'down')
  })

  it('refuses a malformed edge', async () => {
    const { page, edge } = pageHoldingKeys()

    expect(await edge(page, 'smoke-1', 'down', 0.5)).toEqual({
      success: false,
      error: 'Accessory key edge payload is malformed',
    })
  })

  it('refuses an edge that carries no key binding', async () => {
    const { send } = pageHoldingKeys()

    expect(await send({ id: 'smoke-1', trigger: 0, edge: 'down' })).toEqual({
      success: false,
      error: 'Accessory key edge payload is malformed',
    })
    expect(keyEdge).not.toHaveBeenCalled()
  })

  it.each(['destroyed', 'render-process-gone'])(
    'is released when its page emits %s',
    async (gone) => {
      const { page, edge } = pageHoldingKeys()
      await edge(page, 'smoke-1', 'down')

      page.emit(gone)

      expect(keyEdge).toHaveBeenLastCalledWith('smoke-1', 0, F9, 'up')
    },
  )

  it('is released once, by the page that let it go', async () => {
    const { page, edge } = pageHoldingKeys()
    await edge(page, 'smoke-1', 'down')
    await edge(page, 'smoke-1', 'up')

    page.emit('destroyed')

    expect(keyEdge.mock.calls.filter(([, , , sent]) => sent === 'up')).toHaveLength(1)
  })

  it('leaves the keys another page holds down', async () => {
    const { page, edge } = pageHoldingKeys()
    const other = fakePage()
    await edge(page, 'smoke-1', 'down')
    await edge(other, 'fan-1', 'down')

    other.emit('destroyed')

    expect(keyEdge).toHaveBeenCalledWith('fan-1', 0, F9, 'up')
    expect(keyEdge).not.toHaveBeenCalledWith('smoke-1', 0, F9, 'up')
  })
})
