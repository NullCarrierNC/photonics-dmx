import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import type { HelpMenuActions } from '../menu'

const createMainWindow = jest.fn()
const getMainWindow = jest.fn<() => unknown>(() => null)
const setControllerManager = jest.fn()
const setupIpcHandlers = jest.fn()
const setupMenu = jest.fn((_help: HelpMenuActions) => {})
const controllerInit = jest.fn<() => Promise<void>>()
const controllerShutdown = jest.fn<() => Promise<void>>()
const closeAllWindows = jest.fn(async () => {})
const closeWindowsForQuit = jest.fn(async () => true)
const isQuitting = jest.fn(() => false)
const configSettled = jest.fn(async () => {})
const focusMainWindow = jest.fn()
let mockIsPackaged = false

jest.mock('electron', () => ({
  app: {
    getPath: jest.fn(() => '/tmp/photonics-test'),
    getVersion: () => '0.8.0',
    get isPackaged() {
      return mockIsPackaged
    },
    quit: jest.fn(),
    exit: jest.fn(),
  },
  ipcMain: {},
  net: { fetch: jest.fn() },
  shell: { openExternal: jest.fn(async () => {}) },
}))

const startNotices = jest.fn()
const disposeNotices = jest.fn(async () => {})
const checkNotices = jest.fn(async () => ({ outcome: 'up-to-date' }))
const requestPage = jest.fn()
jest.mock('../notices/NoticeService', () => ({
  NoticeService: jest.fn(() => ({
    start: startNotices,
    dispose: disposeNotices,
    check: checkNotices,
    requestPage,
  })),
}))
jest.mock('../notices/noticeEndpoints', () => ({
  resolveNoticeEndpoints: () => ({ feedUrl: 'https://example.test/feed', imageBases: [] }),
}))

jest.mock('../WindowManager', () => ({
  WindowManager: jest.fn(() => ({
    setControllerManager,
    createMainWindow,
    getMainWindow,
    closeAllWindows,
    closeWindowsForQuit,
    isQuitting,
    focusMainWindow,
  })),
}))

jest.mock('../controllers/ControllerManager', () => ({
  ControllerManager: jest.fn(() => ({
    init: controllerInit,
    shutdown: controllerShutdown,
    getFaultHold: jest.fn(),
    getConfig: () => ({
      getPreference: jest.fn(),
      setRecoveryQueuedListener: jest.fn(),
      setUserLightsChangedListener: jest.fn(),
      settled: configSettled,
    }),
  })),
}))

jest.mock('../powerAndSession', () => ({ PowerAndSession: jest.fn() }))

jest.mock('../ipc/index', () => ({ setupIpcHandlers }))
jest.mock('../menu', () => ({ setupMenu }))

const initBlackoutShortcut = jest.fn()
const disposeBlackoutShortcut = jest.fn()
jest.mock('../blackoutShortcut', () => ({
  BlackoutShortcut: jest.fn(() => ({
    init: initBlackoutShortcut,
    set: jest.fn(),
    dispose: disposeBlackoutShortcut,
  })),
}))

jest.mock('../accessoryKeyShortcuts', () => ({
  AccessoryKeyShortcuts: jest.fn(() => ({ init: jest.fn(), dispose: jest.fn() })),
}))

import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { app, shell } from 'electron'
import { Application } from '../application'
import { PACKAGED_SMOKE_ENV } from '../packagedSmoke'
import { RENDERER_RECEIVE } from '../../shared/ipcChannels'
import { resetLogConfiguration, setLogSink } from '../../shared/logger'

/**
 * Puts every module-level mock back to its default, return values and queued implementations
 * included, so each test starts from the same state whatever ran before it.
 */
function resetMocks(): void {
  for (const mock of [
    createMainWindow,
    setControllerManager,
    setupIpcHandlers,
    setupMenu,
    controllerInit,
    focusMainWindow,
    startNotices,
    requestPage,
  ]) {
    mock.mockReset()
  }
  getMainWindow.mockReset().mockReturnValue(null)
  controllerShutdown.mockReset().mockResolvedValue(undefined)
  closeAllWindows.mockReset().mockResolvedValue(undefined)
  closeWindowsForQuit.mockReset().mockResolvedValue(true)
  isQuitting.mockReset().mockReturnValue(false)
  configSettled.mockReset().mockResolvedValue(undefined)
  disposeNotices.mockReset().mockResolvedValue(undefined)
  checkNotices.mockReset().mockResolvedValue({ outcome: 'up-to-date' })
}

beforeEach(resetMocks)

describe('Application init', () => {
  it('brings up the window and IPC before the controllers', async () => {
    const order: string[] = []
    createMainWindow.mockImplementation(() => order.push('window'))
    setupIpcHandlers.mockImplementation(() => order.push('ipc'))
    controllerInit.mockImplementation(async () => {
      order.push('controllers')
    })

    await new Application().init()

    expect(order).toEqual(['window', 'ipc', 'controllers'])
  })

  it('still creates the window and IPC when controller init rejects', async () => {
    controllerInit.mockRejectedValue(new Error('bad config on disk'))

    await expect(new Application().init()).resolves.toBeUndefined()

    expect(createMainWindow).toHaveBeenCalledTimes(1)
    expect(setupIpcHandlers).toHaveBeenCalledTimes(1)
  })

  it('rejects when the window itself cannot be created, leaving nothing to report through', async () => {
    createMainWindow.mockImplementation(() => {
      throw new Error('display unavailable')
    })
    controllerInit.mockResolvedValue(undefined)

    await expect(new Application().init()).rejects.toThrow('display unavailable')

    expect(controllerInit).not.toHaveBeenCalled()
  })

  it('starts the notice checks once the main window is ready to show', async () => {
    const listeners = new Map<string, () => void>()
    getMainWindow.mockReturnValue({
      once: (event: string, listener: () => void) => listeners.set(event, listener),
    })
    controllerInit.mockResolvedValue(undefined)

    await new Application().init()
    expect(startNotices).not.toHaveBeenCalled()
    listeners.get('ready-to-show')?.()

    expect(startNotices).toHaveBeenCalledTimes(1)
  })

  it('stops the notice checks on shutdown', async () => {
    controllerInit.mockResolvedValue(undefined)
    const application = new Application()
    await application.init()

    await application.shutdown()

    expect(disposeNotices).toHaveBeenCalledTimes(1)
  })

  it('lets the notice work stop before the settings settle on shutdown', async () => {
    const order: string[] = []
    disposeNotices.mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
      order.push('notices stopped')
    })
    configSettled.mockImplementationOnce(async () => {
      order.push('settings settled')
    })
    controllerInit.mockResolvedValue(undefined)
    const application = new Application()
    await application.init()

    await application.shutdown()

    expect(order).toEqual(['notices stopped', 'settings settled'])
  })

  it('quits when the last window closes, macOS included', () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    try {
      new Application().handleAllWindowsClosed()
    } finally {
      if (platform) Object.defineProperty(process, 'platform', platform)
    }

    expect(app.quit).toHaveBeenCalledTimes(1)
  })

  it('reports a packaged smoke launch, then quits through the app quit', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'photonics-smoke-'))
    const resultPath = join(dir, 'result.json')
    mockIsPackaged = true
    process.env[PACKAGED_SMOKE_ENV] = resultPath
    try {
      controllerInit.mockResolvedValue(undefined)

      await new Application().init()
      await new Promise((resolve) => setImmediate(resolve))

      expect(JSON.parse(readFileSync(resultPath, 'utf8'))).toEqual({
        passed: false,
        detail: 'there is no main window',
      })
      expect(app.quit).toHaveBeenCalledTimes(1)
      expect(app.exit).not.toHaveBeenCalled()
    } finally {
      mockIsPackaged = false
      delete process.env[PACKAGED_SMOKE_ENV]
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('Application shutdown watchdog', () => {
  /** Records the forced exit in `order` and leaves the test process running. */
  function recordExit(order: string[]) {
    return jest.spyOn(process, 'exit').mockImplementation(((): never => {
      order.push('exit')
      return undefined as never
    }) as never)
  }

  it('gets the log onto disk before it forces a failing exit', async () => {
    // The line saying why the app went is still buffered in the stream when the watchdog fires.
    const order: string[] = []
    controllerShutdown.mockImplementation(() => new Promise<void>(() => {}))

    const exit = recordExit(order)
    setLogSink(() => {})
    jest.useFakeTimers()
    try {
      const application = new Application()
      application.flushLogs = async () => {
        order.push('flush')
      }

      void application.shutdown()
      await jest.advanceTimersByTimeAsync(5000)

      expect(order).toEqual(['flush', 'exit'])
      expect(exit).toHaveBeenCalledWith(1)
    } finally {
      jest.clearAllTimers()
      jest.useRealTimers()
      exit.mockRestore()
      resetLogConfiguration()
    }
  })
  it('blacks the rig out when the notice work never stops before the forced exit', async () => {
    const order: string[] = []
    disposeNotices.mockImplementationOnce(() => new Promise<void>(() => {}))
    controllerShutdown.mockImplementation(async () => {
      order.push('controllers shut down')
    })
    const exit = recordExit(order)
    setLogSink(() => {})
    controllerInit.mockResolvedValue(undefined)
    try {
      const application = new Application()
      await application.init()
      jest.useFakeTimers()
      application.flushLogs = async () => {}

      void application.shutdown()
      await jest.advanceTimersByTimeAsync(5000)

      expect(order).toEqual(['controllers shut down', 'exit'])
    } finally {
      jest.clearAllTimers()
      jest.useRealTimers()
      exit.mockRestore()
      resetLogConfiguration()
    }
  })
})

describe('Application activate', () => {
  it('reopens the main window when only another window is open', () => {
    new Application().handleActivate()

    expect(createMainWindow).toHaveBeenCalledTimes(1)
  })

  it('opens no window while the app closes its windows to quit', () => {
    isQuitting.mockReturnValue(true)

    new Application().handleActivate()

    expect(createMainWindow).not.toHaveBeenCalled()
  })

  it('leaves an open main window where it is', () => {
    getMainWindow.mockReturnValue({})

    new Application().handleActivate()

    expect(createMainWindow).not.toHaveBeenCalled()
  })
})

describe('Application quit', () => {
  it('answers whether every window closed for a Quit', async () => {
    closeWindowsForQuit.mockResolvedValueOnce(false)

    await expect(new Application().closeWindowsForQuit()).resolves.toBe(false)
  })

  it('closes the windows without asking any of them when it shuts down', async () => {
    await new Application().shutdown()

    expect(closeAllWindows).toHaveBeenCalledTimes(1)
    expect(closeWindowsForQuit).not.toHaveBeenCalled()
  })

  it('completes once the settings saves queued at shutdown have landed', async () => {
    let land = (): void => {}
    configSettled.mockImplementationOnce(() => new Promise<void>((resolve) => (land = resolve)))
    let completed = false

    const shutdown = new Application().shutdown().then(() => {
      completed = true
    })
    await new Promise((resolve) => setImmediate(resolve))

    expect(completed).toBe(false)
    land()
    await shutdown
    expect(completed).toBe(true)
  })
})

describe('Application Help menu', () => {
  const send = jest.fn()

  async function helpActions(window: unknown): Promise<HelpMenuActions> {
    getMainWindow.mockReturnValue(window)
    controllerInit.mockResolvedValue(undefined)
    await new Application().init()
    return setupMenu.mock.lastCall![0]
  }

  const loadedWindow = (loading = false) => ({
    once: jest.fn(),
    isDestroyed: () => false,
    webContents: { send, isLoading: () => loading },
  })

  it('leaves the Check for Updates check to the Notifications page', async () => {
    const actions = await helpActions(loadedWindow())

    actions.checkForUpdates()

    await settle()
    expect(send.mock.calls).toEqual([[RENDERER_RECEIVE.NOTICES_OPEN_PAGE, undefined]])
    expect(checkNotices).not.toHaveBeenCalled()
  })

  it('shows the Notifications page in a loaded main window for Check for Updates', async () => {
    const actions = await helpActions(loadedWindow())

    actions.checkForUpdates()

    expect(send).toHaveBeenCalledWith(RENDERER_RECEIVE.NOTICES_OPEN_PAGE, undefined)
    expect(requestPage).not.toHaveBeenCalled()
    expect(focusMainWindow).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['still loading', () => loadedWindow(true)],
    ['closed', () => null],
  ])('holds the page request for a main window %s', async (_label, window) => {
    const actions = await helpActions(window())

    actions.checkForUpdates()

    expect(send).not.toHaveBeenCalledWith(RENDERER_RECEIVE.NOTICES_OPEN_PAGE, undefined)
    expect(requestPage).toHaveBeenCalledTimes(1)
    expect(focusMainWindow).toHaveBeenCalledTimes(1)
  })
})

describe('Application Help documentation', () => {
  it('opens the documentation in the browser', async () => {
    controllerInit.mockResolvedValue(undefined)
    await new Application().init()

    setupMenu.mock.lastCall![0].openDocumentation()

    expect(jest.mocked(shell.openExternal)).toHaveBeenCalledWith('https://photonics.rocks/docs/')
  })
})

/** Runs the promise ticks a notice check takes. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve()
}
