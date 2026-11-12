/**
 * Startup ordering in `main/index.ts`.
 *
 * Everything that builds the window, the IPC surface and the error dialog runs inside the one
 * `whenReady` callback, so anything earlier in that callback that throws takes all of it with it
 * and leaves a process the user cannot see or quit. The file log sink is the first thing in there
 * and it creates its directory up front, which is the throw most likely to happen in the field.
 */
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import type { LogEntry } from '../../shared/logger'

const applicationInit = jest.fn<() => Promise<void>>()
const applicationShutdown = jest.fn<() => Promise<void>>()
const closeWindowsForQuit = jest.fn<() => Promise<boolean>>()
const handleSecondInstance = jest.fn()
const handleActivate = jest.fn()
const applicationCtor = jest.fn()
/** Each Application the entry point built, holding what it handed over. */
const builtApplications: { shutdownForSessionEnd: (() => void) | null }[] = []
let mockIsPackaged = false
let mockAppData = '/tmp/photonics-startup-test'
let mockHasInstanceLock = true
let mockSwitches: string[] = []
const createFileLogSink = jest.fn()
const installCsp = jest.fn()
const installPermissionHandlers = jest.fn()
const showErrorBox = jest.fn()
const appExit = jest.fn()
const appOn = jest.fn()
const stopHangWatchdog = jest.fn(async () => {})
const startHangWatchdog = jest.fn((_logsDir: string, _workerPath: string) => ({
  stop: stopHangWatchdog,
}))

let readyResolve: (() => void) | undefined
const whenReady = jest.fn(
  () =>
    new Promise<void>((resolve) => {
      readyResolve = resolve
    }),
)

jest.mock('electron', () => ({
  app: {
    whenReady,
    getPath: jest.fn(() => mockAppData),
    getVersion: jest.fn(() => '0.0.0'),
    on: appOn,
    exit: appExit,
    requestSingleInstanceLock: () => mockHasInstanceLock,
    quit: jest.fn(),
    get isPackaged() {
      return mockIsPackaged
    },
    commandLine: {
      appendSwitch: jest.fn(),
      hasSwitch: (name: string) => mockSwitches.includes(name),
    },
    name: '',
  },
  BrowserWindow: { getAllWindows: jest.fn(() => [{}]) },
  dialog: { showErrorBox },
}))

jest.mock('@electron-toolkit/utils', () => ({
  electronApp: { setAppUserModelId: jest.fn() },
  optimizer: { watchWindowShortcuts: jest.fn() },
}))

jest.mock('../rendererSessionSecurity', () => ({
  installDefaultSessionContentSecurityPolicy: installCsp,
  installDefaultSessionPermissionHandlers: installPermissionHandlers,
}))

jest.mock('../rendererScheme', () => ({ serveRendererFromScheme: jest.fn() }))

jest.mock('../logging/fileLogSink', () => ({
  createFileLogSink: (...args: unknown[]) => createFileLogSink(...args),
}))

jest.mock('../diagnostics/hangWatchdog', () => ({
  startHangWatchdog: (logsDir: string, workerPath: string) =>
    startHangWatchdog(logsDir, workerPath),
}))

jest.mock('../application', () => ({
  Application: class {
    constructor() {
      applicationCtor()
      builtApplications.push(this)
    }
    init = applicationInit
    shutdown = applicationShutdown
    closeWindowsForQuit = closeWindowsForQuit
    flushLogs: (() => Promise<void>) | null = null
    shutdownForSessionEnd: (() => void) | null = null
    handleSecondInstance = handleSecondInstance
    handleAllWindowsClosed = jest.fn()
    handleActivate = handleActivate
    getControllerManager = jest.fn(() => null)
  },
}))

/**
 * The logger the entry point is holding.
 *
 * `resetModules` gives each test its own copy of the module graph, so the file's own static import
 * would be a different instance from the one whose floor the entry point just set.
 */
function loadedLogger(): Promise<typeof import('../../shared/logger')> {
  return import('../../shared/logger')
}

/** Load the entry point and run its ready callback to completion. */
async function startUp(): Promise<void> {
  await import('../index')
  readyResolve?.()
  // Two turns: one for the ready promise, one for the callback body's own continuation.
  await Promise.resolve()
  await Promise.resolve()
}

/** The process events the entry point listens on at module scope, once per load. */
const PROCESS_EVENTS: string[] = ['uncaughtException', 'unhandledRejection', 'SIGINT', 'SIGTERM']

type ProcessListener = (...args: unknown[]) => void

/** The process as a plain emitter, which takes any event name. */
const processEvents: NodeJS.EventEmitter = process

function processListeners(event: string): ProcessListener[] {
  return processEvents.listeners(event) as ProcessListener[]
}

describe('main startup', () => {
  let listenersBefore = new Set<ProcessListener>()

  beforeEach(() => {
    listenersBefore = new Set(PROCESS_EVENTS.flatMap(processListeners))
    jest.resetModules()
    readyResolve = undefined
    applicationInit.mockReset()
    applicationInit.mockResolvedValue(undefined)
    applicationShutdown.mockReset()
    applicationShutdown.mockResolvedValue(undefined)
    closeWindowsForQuit.mockReset()
    closeWindowsForQuit.mockResolvedValue(true)
    handleSecondInstance.mockReset()
    handleActivate.mockReset()
    mockIsPackaged = false
    mockAppData = '/tmp/photonics-startup-test'
    applicationCtor.mockReset()
    builtApplications.length = 0
    createFileLogSink.mockReset()
    createFileLogSink.mockReturnValue({ sink: jest.fn(), close: jest.fn(async () => {}) })
    installCsp.mockReset()
    installPermissionHandlers.mockReset()
    showErrorBox.mockReset()
    appExit.mockReset()
    appOn.mockReset()
    startHangWatchdog.mockClear()
    stopHangWatchdog.mockClear()
    mockHasInstanceLock = true
    mockSwitches = []
  })

  // Each test loads a fresh copy of the entry point, which adds its own process listeners.
  afterEach(() => {
    for (const event of PROCESS_EVENTS) {
      for (const listener of processListeners(event)) {
        if (!listenersBefore.has(listener)) {
          processEvents.removeListener(event, listener)
        }
      }
    }
  })

  it('builds the application once Electron is ready', async () => {
    await startUp()

    expect(installCsp).toHaveBeenCalled()
    expect(installPermissionHandlers).toHaveBeenCalled()
    expect(startHangWatchdog).toHaveBeenCalledWith(
      path.join('/tmp/photonics-startup-test', 'Photonics.rocks', 'logs'),
      expect.stringMatching(/workers[\\/]hangWatchdog\.js$/),
    )
    expect(applicationCtor).toHaveBeenCalledTimes(1)
    expect(applicationInit).toHaveBeenCalledTimes(1)
  })

  it('watches window shortcuts before the application builds its first window', async () => {
    const order: string[] = []
    appOn.mockImplementation((event: unknown) => {
      if (event === 'browser-window-created') order.push('watch')
    })
    applicationInit.mockImplementation(async () => {
      order.push('init')
    })

    await startUp()

    expect(order).toEqual(['watch', 'init'])
  })

  it('carries on to the window when the log directory cannot be created', async () => {
    createFileLogSink.mockImplementation(() => {
      throw new Error('EACCES: permission denied')
    })

    await startUp()

    expect(applicationCtor).toHaveBeenCalledTimes(1)
    expect(applicationInit).toHaveBeenCalledTimes(1)
    expect(showErrorBox).not.toHaveBeenCalled()
  })

  it('reports a failure to build the application rather than idling with no window', async () => {
    applicationCtor.mockImplementation(() => {
      throw new Error('appData is unwritable')
    })

    await startUp()
    await new Promise((resolve) => setImmediate(resolve))

    expect(showErrorBox).toHaveBeenCalled()
    expect(appExit).toHaveBeenCalledWith(1)
  })

  it.each([
    [
      'the application cannot be built',
      () => {
        applicationCtor.mockImplementation(() => {
          throw new Error('appData is unwritable')
        })
      },
    ],
    [
      'the application fails to start',
      () => {
        applicationInit.mockRejectedValue(new Error('the window could not be created'))
      },
    ],
  ])('flushes the log before exiting when %s', async (_case, fail) => {
    const order: string[] = []
    createFileLogSink.mockReturnValue({
      sink: jest.fn(),
      close: jest.fn(async () => {
        order.push('flush')
      }),
    })
    showErrorBox.mockImplementation(() => order.push('box'))
    appExit.mockImplementation(() => order.push('exit'))
    fail()

    await startUp()
    await new Promise((resolve) => setImmediate(resolve))

    expect(order).toEqual(['box', 'flush', 'exit'])
    expect(appExit).toHaveBeenCalledWith(1)
  })

  it('names the startup error box to the hang watchdog while it is open', async () => {
    const marker = await import('../../shared/blockingCallMarker')
    const buffer = new SharedArrayBuffer(marker.MARKER_BUFFER_BYTES)
    marker.attachMarkerBuffer(buffer)
    const inside: Array<string | undefined> = []
    showErrorBox.mockImplementation(() => {
      inside.push(marker.readBlockingCall(marker.markerViews(buffer))?.label)
    })
    applicationCtor.mockImplementation(() => {
      throw new Error('appData is unwritable')
    })

    await startUp()
    marker.attachMarkerBuffer(null)

    expect(inside).toEqual(['the startup error box'])
  })

  it('clears the startup error box mark when the box throws', async () => {
    const marker = await import('../../shared/blockingCallMarker')
    const buffer = new SharedArrayBuffer(marker.MARKER_BUFFER_BYTES)
    marker.attachMarkerBuffer(buffer)
    const markedOnReport: Array<string | undefined> = []
    createFileLogSink.mockReturnValue({
      sink: jest.fn((entry: { message: string }) => {
        if (entry.message === 'Failed to initialize application:') {
          markedOnReport.push(marker.readBlockingCall(marker.markerViews(buffer))?.label)
        }
      }),
      close: jest.fn(async () => {}),
    })
    showErrorBox.mockImplementationOnce(() => {
      throw new Error('no display')
    })
    applicationCtor.mockImplementation(() => {
      throw new Error('appData is unwritable')
    })

    await startUp()
    await new Promise((resolve) => setImmediate(resolve))
    marker.attachMarkerBuffer(null)

    expect(markedOnReport).toEqual([undefined, undefined])
  })

  it('stops a packaged launch with --remote-debugging-port before building anything', async () => {
    mockIsPackaged = true
    mockSwitches = ['remote-debugging-port']
    const exit = jest.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
    try {
      await startUp()

      expect(exit).toHaveBeenCalledWith(1)
      expect(exit.mock.invocationCallOrder[0]).toBeLessThan(
        whenReady.mock.invocationCallOrder[0] ?? Infinity,
      )
    } finally {
      exit.mockRestore()
    }
  })

  it('quits a second launch rather than running two copies', async () => {
    mockHasInstanceLock = false

    await startUp()

    expect(appExit).toHaveBeenCalledWith(0)
    expect(applicationCtor).not.toHaveBeenCalled()
  })

  it('hands a second launch back to the window this one already has', async () => {
    await startUp()

    const secondInstance = appOn.mock.calls.find((c) => c[0] === 'second-instance')?.[1]
    ;(secondInstance as () => void)()

    expect(handleSecondInstance).toHaveBeenCalledTimes(1)
  })

  it('hands every Dock activation to the application, with windows open or not', async () => {
    await startUp()

    const activate = appOn.mock.calls.find((c) => c[0] === 'activate')?.[1]
    ;(activate as () => void)()

    expect(handleActivate).toHaveBeenCalledTimes(1)
  })

  /** Sends the app the Quit a menu, Cmd+Q or the Dock sends, and lets it run to its end. */
  async function quit(): Promise<void> {
    const beforeQuit = appOn.mock.calls.find((c) => c[0] === 'before-quit')?.[1]
    ;(beforeQuit as (event: { preventDefault: () => void }) => void)({ preventDefault: jest.fn() })
    for (let i = 0; i < 5; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
  }

  it('shuts down on a Quit once every window has closed', async () => {
    await startUp()

    await quit()

    expect(closeWindowsForQuit).toHaveBeenCalledTimes(1)
    expect(applicationShutdown).toHaveBeenCalledTimes(1)
    expect(appExit).toHaveBeenCalledWith(0)
  })

  it('stops the hang watchdog and leaves no timer behind once the log has closed on Quit', async () => {
    await startUp()
    expect(startHangWatchdog).toHaveBeenCalledTimes(1)

    jest.useFakeTimers()
    try {
      const beforeQuit = appOn.mock.calls.find((c) => c[0] === 'before-quit')?.[1]
      ;(beforeQuit as (event: { preventDefault: () => void }) => void)({
        preventDefault: jest.fn(),
      })
      await jest.advanceTimersByTimeAsync(0)

      expect(appExit).toHaveBeenCalledWith(0)
      expect(stopHangWatchdog).toHaveBeenCalledTimes(1)
      expect(jest.getTimerCount()).toBe(0)
    } finally {
      jest.clearAllTimers()
      jest.useRealTimers()
    }
  })

  it('shuts down at once on a Windows session end, and a Quit meanwhile does nothing', async () => {
    await startUp()

    builtApplications[0].shutdownForSessionEnd?.()
    await quit()

    expect(applicationShutdown).toHaveBeenCalledTimes(1)
    expect(closeWindowsForQuit).not.toHaveBeenCalled()
    expect(appExit).toHaveBeenCalledWith(0)
  })

  it('keeps the app and its controllers running when a window stays open on Quit', async () => {
    closeWindowsForQuit.mockResolvedValue(false)
    await startUp()

    await quit()

    expect(applicationShutdown).not.toHaveBeenCalled()
    expect(appExit).not.toHaveBeenCalled()
  })

  it('quits on the next Quit after closing the windows failed', async () => {
    closeWindowsForQuit.mockRejectedValueOnce(new Error('the window state could not be saved'))
    await startUp()

    await quit()
    expect(appExit).not.toHaveBeenCalled()
    await quit()

    expect(closeWindowsForQuit).toHaveBeenCalledTimes(2)
    expect(appExit).toHaveBeenCalledWith(0)
  })

  it('keeps the configuration account recording when a packaged build raises the floor', async () => {
    // The floor answers to the engine, which logs per frame. These scopes log a handful of lines a
    // launch and are the only record of what a migration or a recovery did to the user's own files.
    mockIsPackaged = true

    const entries: LogEntry[] = []
    await startUp()
    const logger = await loadedLogger()
    logger.setLogSink((entry) => entries.push(entry))
    try {
      logger.createLogger('ConfigFile').info('recovered from a parse failure')
      logger.createLogger('LightTransitionController').info('frame chatter')
      logger.createLogger('Main').error('a real failure')
    } finally {
      logger.resetLogConfiguration()
    }

    expect(entries.map((e) => e.scope)).toEqual(['ConfigFile', 'Main'])
  })

  it('names the logs folder in the log file with the home folder as ~', async () => {
    const home = path.join('/Users', 'someone')
    mockAppData = path.join(home, 'Library', 'Application Support')
    const entries: LogEntry[] = []
    createFileLogSink.mockReturnValue({
      sink: jest.fn((entry: LogEntry) => entries.push(entry)),
      close: jest.fn(async () => {}),
    })
    await startUp()

    const actual =
      jest.requireActual<typeof import('../logging/fileLogSink')>('../logging/fileLogSink')
    const logsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'photonics-startup-logs-'))
    try {
      const { sink, close } = actual.createFileLogSink({ logsDir, homeDir: home })
      for (const entry of entries) sink(entry)
      await close()
      const text = fs.readFileSync(path.join(logsDir, fs.readdirSync(logsDir)[0]), 'utf-8')

      const logs = path.join('~', 'Library', 'Application Support', 'Photonics.rocks', 'logs')
      expect(text).toContain(`Writing logs to ${logs}`)
      expect(text).not.toContain('someone')
    } finally {
      fs.rmSync(logsDir, { recursive: true, force: true })
    }
  })

  it('keeps warnings when a packaged build raises the floor', async () => {
    mockIsPackaged = true

    const entries: LogEntry[] = []
    await startUp()
    const logger = await loadedLogger()
    logger.setLogSink((entry) => entries.push(entry))
    try {
      logger.createLogger('LightTransitionController').warn('a sender fell behind')
      logger.createLogger('LightTransitionController').info('frame chatter')
    } finally {
      logger.resetLogConfiguration()
    }

    expect(entries.map((e) => `${e.level} ${e.message}`)).toEqual(['warn a sender fell behind'])
  })

  it.each(['SIGINT', 'SIGTERM'] as const)(
    'flushes the log before a forced exit on %s',
    async (signal) => {
      const order: string[] = []
      const closeFileLog = jest.fn(async () => {
        order.push('flush')
      })
      createFileLogSink.mockReturnValue({ sink: jest.fn(), close: closeFileLog })
      applicationShutdown.mockImplementation(() => new Promise<void>(() => {}))

      const before = new Set(process.listeners(signal))
      await startUp()
      const handler = process.listeners(signal).find((l) => !before.has(l))

      const exit = jest.spyOn(process, 'exit').mockImplementation(((): never => {
        order.push('exit')
        return undefined as never
      }) as never)
      const logger = await loadedLogger()
      logger.setLogSink(() => {})
      jest.useFakeTimers()
      try {
        void handler?.(signal)
        await jest.advanceTimersByTimeAsync(2000)

        expect(order).toEqual(['flush', 'exit'])
        expect(exit).toHaveBeenCalledWith(1)
      } finally {
        jest.clearAllTimers()
        jest.useRealTimers()
        exit.mockRestore()
        logger.resetLogConfiguration()
      }
    },
  )
})
