import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'

const appListeners = new Map<string, (() => void)[]>()

jest.mock('electron', () => ({
  app: {
    on: jest.fn((event: string, handler: () => void) => {
      appListeners.set(event, [...(appListeners.get(event) ?? []), handler])
    }),
    removeListener: jest.fn((event: string, handler: () => void) => {
      appListeners.set(
        event,
        (appListeners.get(event) ?? []).filter((h) => h !== handler),
      )
    }),
  },
  BrowserWindow: { getFocusedWindow: jest.fn(() => null), getAllWindows: jest.fn(() => [{}]) },
  globalShortcut: { register: jest.fn(() => true), unregister: jest.fn() },
}))

import { BrowserWindow, globalShortcut } from 'electron'
import { AccessoryKeyShortcuts, accessoryAccelerator } from '../accessoryKeyShortcuts'
import { AccessoryOutputState } from '../../photonics-dmx/controllers/AccessoryOutputState'
import { smokeMachine } from '../../photonics-dmx/tests/helpers/accessories'
import type { AccessoryKeyBinding } from '../../photonics-dmx/types/accessories'

const getFocusedWindow = BrowserWindow.getFocusedWindow as jest.MockedFunction<() => unknown>
const register = globalShortcut.register as jest.MockedFunction<
  (accelerator: string, callback: () => void) => boolean
>
const unregister = globalShortcut.unregister as jest.MockedFunction<(accelerator: string) => void>

const key = (code: string, mods: Partial<AccessoryKeyBinding> = {}): AccessoryKeyBinding => ({
  code,
  ctrl: false,
  alt: false,
  shift: false,
  meta: false,
  ...mods,
})

function systemWide(code: string, mods: Partial<AccessoryKeyBinding> = {}) {
  return smokeMachine({
    triggers: [
      { type: 'fog' },
      { type: 'key', binding: key(code, mods), mode: 'one-shot', scope: 'system-wide' },
    ],
  })
}

function emit(event: string): void {
  for (const handler of appListeners.get(event) ?? []) handler()
}

const fire = jest.fn()
let shortcuts: AccessoryKeyShortcuts
let output: AccessoryOutputState

beforeEach(() => {
  jest.clearAllMocks()
  appListeners.clear()
  jest.useFakeTimers()
  getFocusedWindow.mockReturnValue(null)
  register.mockReturnValue(true)
  shortcuts = new AccessoryKeyShortcuts()
  output = new AccessoryOutputState()
})

afterEach(() => {
  shortcuts.dispose()
  jest.useRealTimers()
})

describe('accessoryAccelerator', () => {
  it.each([
    [key('F9'), 'F9'],
    [key('KeyS', { ctrl: true, shift: true }), 'Control+Shift+S'],
    [key('Digit1', { alt: true }), 'Alt+1'],
    [key('BracketLeft', { meta: true }), 'Super+['],
  ])('names %j as %s', (binding, accelerator) => {
    expect(accessoryAccelerator(binding)).toBe(accelerator)
  })

  it('names nothing for a key Electron has no name for', () => {
    expect(accessoryAccelerator(key('IntlBackslash', { ctrl: true }))).toBeNull()
  })
})

describe('AccessoryKeyShortcuts', () => {
  it('holds a system-wide key while Photonics is in the background and fires its accessory', () => {
    output.setAccessories([systemWide('F9')])
    shortcuts.init(fire, output)

    expect(register).toHaveBeenCalledWith('F9', expect.any(Function))
    register.mock.calls[0]![1]()
    expect(fire).toHaveBeenCalledWith({ id: 'smoke-1', trigger: 1 })
  })

  it('lets go of the key while a Photonics window has focus', () => {
    output.setAccessories([systemWide('F9')])
    shortcuts.init(fire, output)

    getFocusedWindow.mockReturnValue({})
    emit('browser-window-focus')
    jest.advanceTimersByTime(50)

    expect(unregister).toHaveBeenCalledWith('F9')
  })

  it('binds nothing for a key bound only in focus', () => {
    output.setAccessories([
      smokeMachine({
        triggers: [{ type: 'key', binding: key('F9'), mode: 'one-shot', scope: 'focused' }],
      }),
    ])
    shortcuts.init(fire, output)

    expect(register).not.toHaveBeenCalled()
  })

  it('follows a saved list, releasing a key the list drops', () => {
    output.setAccessories([systemWide('F9')])
    shortcuts.init(fire, output)

    output.setAccessories([systemWide('F10')])

    expect(unregister).toHaveBeenCalledWith('F9')
    expect(register).toHaveBeenLastCalledWith('F10', expect.any(Function))
  })

  it('releases every key on dispose', () => {
    output.setAccessories([systemWide('F9')])
    shortcuts.init(fire, output)

    shortcuts.dispose()

    expect(unregister).toHaveBeenCalledWith('F9')
  })
})
