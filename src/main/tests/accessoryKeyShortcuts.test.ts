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
import { AccessoryKeyShortcuts } from '../accessoryKeyShortcuts'
import { openNativeDialog } from './helpers/nativeDialog'
import { AccessoryOutputState } from '../../photonics-dmx/controllers/AccessoryOutputState'
import { smokeMachine } from '../../photonics-dmx/tests/helpers/accessories'
import { parseDmxAccessory } from '../../photonics-dmx/helpers/accessoryParsing'
import {
  accessoryKeyAccelerator,
  type AccessoryKeyBinding,
} from '../../photonics-dmx/types/accessories'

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

describe('accessoryKeyAccelerator', () => {
  it.each([
    [key('F9'), 'F9'],
    [key('KeyS', { ctrl: true, shift: true }), 'Control+Shift+S'],
    [key('Digit1', { alt: true }), 'Alt+1'],
    [key('BracketLeft', { meta: true }), 'Super+['],
  ])('names %j as %s', (binding, accelerator) => {
    expect(accessoryKeyAccelerator(binding)).toBe(accelerator)
  })

  it.each([
    ['NumpadAdd', 'Control+numadd'],
    ['NumpadSubtract', 'Control+numsub'],
    ['NumpadMultiply', 'Control+nummult'],
    ['NumpadDivide', 'Control+numdiv'],
    ['NumpadDecimal', 'Control+numdec'],
    ['NumLock', 'Control+Numlock'],
    ['ScrollLock', 'Control+Scrolllock'],
    ['PrintScreen', 'Control+PrintScreen'],
  ])('names Ctrl+%s as %s', (code, accelerator) => {
    expect(accessoryKeyAccelerator(key(code, { ctrl: true }))).toBe(accelerator)
  })

  it('names nothing for a key Electron has no name for', () => {
    expect(accessoryKeyAccelerator(key('IntlBackslash', { ctrl: true }))).toBeNull()
  })

  it('names every binding the parser takes system wide', () => {
    const codes = [
      ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((letter) => `Key${letter}`),
      ...Array.from({ length: 10 }, (_, digit) => `Digit${digit}`),
      ...Array.from({ length: 10 }, (_, digit) => `Numpad${digit}`),
      ...Array.from({ length: 25 }, (_, n) => `F${n + 1}`),
      ...['NumpadAdd', 'NumpadSubtract', 'NumpadMultiply', 'NumpadDivide', 'NumpadDecimal'],
      ...['NumpadEnter', 'NumpadEqual', 'NumpadComma', 'NumLock', 'ScrollLock', 'PrintScreen'],
      ...['Pause', 'ContextMenu', 'IntlBackslash', 'IntlRo', 'IntlYen', 'Lang1', 'Lang2'],
      ...['Space', 'Enter', 'Tab', 'Backspace', 'Delete', 'Insert', 'Home', 'End'],
      ...['PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'],
      ...['Minus', 'Equal', 'BracketLeft', 'BracketRight', 'Backslash', 'Semicolon'],
      ...['Quote', 'Comma', 'Period', 'Slash', 'Backquote', 'CapsLock', 'Help'],
      ...['AudioVolumeUp', 'MediaPlayPause', 'BrowserBack'],
    ]
    const modifiers: Partial<AccessoryKeyBinding>[] = [
      {},
      { shift: true },
      { ctrl: true },
      { alt: true },
      { meta: true },
      { ctrl: true, shift: true },
    ]
    const unnamed: string[] = []
    for (const code of codes) {
      for (const mods of modifiers) {
        const parsed = parseDmxAccessory(systemWide(code, mods), 'a')
        if (parsed.ok && accessoryKeyAccelerator(key(code, mods)) === null) {
          unnamed.push(`${JSON.stringify(mods)} ${code}`)
        }
      }
    }
    expect(unnamed).toEqual([])
  })
})

describe('AccessoryKeyShortcuts', () => {
  it('holds a system-wide key while Photonics is in the background and fires its accessory', () => {
    output.setAccessories([systemWide('F9')])
    shortcuts.init(fire, output)

    expect(register).toHaveBeenCalledWith('F9', expect.any(Function))
    register.mock.calls[0]![1]()
    expect(fire).toHaveBeenCalledWith({ id: 'smoke-1', trigger: 1, binding: key('F9') })
  })

  it('fires once for a key held down while the OS repeats it', () => {
    output.setAccessories([systemWide('F9')])
    shortcuts.init(fire, output)
    const press = register.mock.calls[0]![1]

    press()
    jest.advanceTimersByTime(500)
    for (let i = 0; i < 60; i++) {
      press()
      jest.advanceTimersByTime(33)
    }

    expect(fire).toHaveBeenCalledTimes(1)
  })

  it('fires again for a fresh press once the key has been let go', () => {
    output.setAccessories([systemWide('F9')])
    shortcuts.init(fire, output)
    const press = register.mock.calls[0]![1]

    press()
    jest.advanceTimersByTime(1500)
    press()

    expect(fire).toHaveBeenCalledTimes(2)
  })

  it('lets go of the key while a Photonics window has focus', () => {
    output.setAccessories([systemWide('F9')])
    shortcuts.init(fire, output)

    getFocusedWindow.mockReturnValue({ webContents: { isCrashed: () => false } })
    emit('browser-window-focus')
    jest.advanceTimersByTime(50)

    expect(unregister).toHaveBeenCalledWith('F9')
  })

  it('holds a system-wide key while a dialog the app opened is up', async () => {
    output.setAccessories([systemWide('F9')])
    const closeDialog = openNativeDialog()

    shortcuts.init(fire, output)
    jest.advanceTimersByTime(50)
    const heldWhileUp = register.mock.calls.map(([accelerator]) => accelerator)
    register.mock.calls.at(-1)?.[1]()
    await closeDialog()

    expect(heldWhileUp).toEqual(['F9'])
    expect(fire).toHaveBeenCalledTimes(1)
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
