import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import {
  createFakeBrowserWindow as mockCreateFakeBrowserWindow,
  type FakeBrowserWindow,
} from './fakeBrowserWindow'

const mockBuilt: FakeBrowserWindow[] = []

jest.mock('electron', () => ({
  BrowserWindow: jest.fn((options: Record<string, unknown>) => {
    const window = mockCreateFakeBrowserWindow(options)
    mockBuilt.push(window)
    return window
  }),
  shell: { openExternal: jest.fn() },
  screen: {
    getAllDisplays: jest.fn(() => [{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }]),
    getPrimaryDisplay: jest.fn(() => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } })),
  },
}))
jest.mock('@electron-toolkit/utils', () => ({ is: { dev: false } }))
jest.mock('../rendererSessionSecurity', () => ({ denyWebContentsWillNavigate: jest.fn() }))
jest.mock('../../shared/logger', () => {
  const error = jest.fn()
  return {
    createLogger: () => ({ error, warn: jest.fn(), info: jest.fn(), debug: jest.fn() }),
    __error: error,
  }
})

import { WindowManager } from '../WindowManager'

const logError = jest.requireMock<{ __error: jest.Mock }>('../../shared/logger').__error

function lastBuiltWindow(): FakeBrowserWindow {
  const window = mockBuilt.at(-1)
  if (!window) throw new Error('No window was built')
  return window
}

function manager(): WindowManager {
  return new WindowManager()
}

const CRASH = { reason: 'crashed', exitCode: 139 }

describe("a window's page that stops running", () => {
  beforeEach(() => {
    jest.clearAllMocks()
    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('logs the reason and exit code as an error', () => {
    manager().openCueEditorWindow()

    lastBuiltWindow().webContents.emit('render-process-gone', {}, CRASH)

    expect(logError).toHaveBeenCalledWith(expect.stringMatching(/crashed.*139/))
  })

  it('reloads the main window', () => {
    manager().createMainWindow()
    const main = lastBuiltWindow()

    main.webContents.emit('render-process-gone', {}, CRASH)

    expect(main.webContents.reload).toHaveBeenCalledTimes(1)
  })

  it('leaves a pop-out window for the user to close or reopen', () => {
    manager().openCueEditorWindow()
    const editor = lastBuiltWindow()

    editor.webContents.emit('render-process-gone', {}, CRASH)

    expect(editor.webContents.reload).not.toHaveBeenCalled()
  })

  it('leaves the main window after a second stop soon after its reload', () => {
    manager().createMainWindow()
    const main = lastBuiltWindow()

    main.webContents.emit('render-process-gone', {}, CRASH)
    jest.advanceTimersByTime(1000)
    main.webContents.emit('render-process-gone', {}, CRASH)

    expect(main.webContents.reload).toHaveBeenCalledTimes(1)
  })
})
