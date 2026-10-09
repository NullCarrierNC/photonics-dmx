import { beforeEach, describe, expect, it, jest } from '@jest/globals'

const createMainWindow = jest.fn()
const getMainWindow = jest.fn<() => unknown>(() => null)
const setControllerManager = jest.fn()
const setupIpcHandlers = jest.fn()
const setupMenu = jest.fn()
const controllerInit = jest.fn<() => Promise<void>>()
const controllerShutdown = jest.fn<() => Promise<void>>()
const closeAllWindows = jest.fn(async () => {})
const closeWindowsForQuit = jest.fn(async () => true)
const isQuitting = jest.fn(() => false)
const configSettled = jest.fn(async () => {})

jest.mock('electron', () => ({
  app: {
    getPath: jest.fn(() => '/tmp/photonics-test'),
    getVersion: () => '0.8.0',
    isPackaged: false,
    quit: jest.fn(),
  },
  ipcMain: {},
  net: { fetch: jest.fn() },
  shell: { openExternal: jest.fn() },
}))

const startNotices = jest.fn()
const disposeNotices = jest.fn()
jest.mock('../notices/NoticeService', () => ({
  NoticeService: jest.fn(() => ({ start: startNotices, dispose: disposeNotices })),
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
  })),
}))

jest.mock('../controllers/ControllerManager', () => ({
  ControllerManager: jest.fn(() => ({
    init: controllerInit,
    shutdown: controllerShutdown,
    getConfig: () => ({
      getPreference: jest.fn(),
      setRecoveryQueuedListener: jest.fn(),
      settled: configSettled,
    }),
  })),
}))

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

import { Application } from '../application'
import { resetLogConfiguration, setLogSink } from '../../shared/logger'

describe('Application init', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    controllerInit.mockReset()
    controllerShutdown.mockReset()
    controllerShutdown.mockResolvedValue(undefined)
    createMainWindow.mockReset()
    getMainWindow.mockReset()
    setControllerManager.mockReset()
    setupIpcHandlers.mockReset()
    setupMenu.mockReset()
  })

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
    getMainWindow.mockReturnValue(null)
  })

  it('stops the notice checks on shutdown', async () => {
    controllerInit.mockResolvedValue(undefined)
    const application = new Application()
    await application.init()

    await application.shutdown()

    expect(disposeNotices).toHaveBeenCalledTimes(1)
  })
})

describe('Application shutdown watchdog', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    controllerShutdown.mockReset()
    controllerShutdown.mockResolvedValue(undefined)
  })

  it('gets the log onto disk before it forces a failing exit', async () => {
    // The line saying why the app went is still buffered in the stream when the watchdog fires.
    const order: string[] = []
    controllerShutdown.mockImplementation(() => new Promise<void>(() => {}))

    const exit = jest.spyOn(process, 'exit').mockImplementation(((): never => {
      order.push('exit')
      return undefined as never
    }) as never)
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
})

describe('Application activate', () => {
  beforeEach(() => {
    createMainWindow.mockReset()
    getMainWindow.mockReset()
  })

  it('reopens the main window when only another window is open', () => {
    getMainWindow.mockReturnValue(null)

    new Application().handleActivate()

    expect(createMainWindow).toHaveBeenCalledTimes(1)
  })

  it('opens no window while the app closes its windows to quit', () => {
    getMainWindow.mockReturnValue(null)
    isQuitting.mockReturnValue(true)

    new Application().handleActivate()

    expect(createMainWindow).not.toHaveBeenCalled()
    isQuitting.mockReturnValue(false)
  })

  it('leaves an open main window where it is', () => {
    getMainWindow.mockReturnValue({})

    new Application().handleActivate()

    expect(createMainWindow).not.toHaveBeenCalled()
  })
})

describe('Application quit', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    controllerShutdown.mockReset()
    controllerShutdown.mockResolvedValue(undefined)
  })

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
