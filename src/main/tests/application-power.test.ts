import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { EventEmitter } from 'node:events'

jest.mock('dgram', () => {
  const { FakeUdpSocket } = jest.requireActual<
    typeof import('../../photonics-dmx/tests/helpers/fakeUdpSocket')
  >('../../photonics-dmx/tests/helpers/fakeUdpSocket')
  return { Socket: FakeUdpSocket, createSocket: (options: unknown) => new FakeUdpSocket(options) }
})

/** Records each blocker the app holds, by id, as Electron's powerSaveBlocker would. */
function fakeBlocker(): {
  start: (type: 'prevent-app-suspension') => number
  stop: (id: number) => void
  held: () => string[]
} {
  let nextId = 1
  const held = new Map<number, string>()
  return {
    start: (type) => {
      const id = nextId++
      held.set(id, type)
      return id
    },
    stop: (id) => {
      held.delete(id)
    },
    held: () => [...held.values()],
  }
}

/** Electron's app, announcing each window as it opens. */
function fakeApp(): EventEmitter {
  return Object.assign(new EventEmitter(), {
    getPath: jest.fn(() => '/tmp/photonics-test'),
    getVersion: () => '0.8.0',
    isPackaged: false,
    quit: jest.fn(),
    exit: jest.fn(),
  })
}

let electronApp = fakeApp()
let powerMonitor = new EventEmitter()
let blocker = fakeBlocker()
let mainWindow = new EventEmitter()

/** Opens a window the way Electron does, announcing it on the app. */
function openWindow(): EventEmitter {
  const window = new EventEmitter()
  electronApp.emit('browser-window-created', {}, window)
  return window
}

jest.mock('electron', () => ({
  get app() {
    return electronApp
  },
  ipcMain: {},
  net: { fetch: jest.fn() },
  shell: { openExternal: jest.fn(async () => {}) },
  get powerMonitor() {
    return powerMonitor
  },
  get powerSaveBlocker() {
    return blocker
  },
}))

jest.mock('../WindowManager', () => ({
  WindowManager: jest.fn(() => ({
    setControllerManager: jest.fn(),
    createMainWindow: jest.fn(() => {
      mainWindow = openWindow()
    }),
    getMainWindow: () => mainWindow,
    closeAllWindows: jest.fn(async () => {}),
  })),
}))

jest.mock('../notices/NoticeService', () => ({
  NoticeService: jest.fn(() => ({ start: jest.fn(), dispose: jest.fn(async () => {}) })),
}))
jest.mock('../notices/noticeEndpoints', () => ({
  resolveNoticeEndpoints: () => ({ feedUrl: 'https://example.test/feed', imageBases: [] }),
}))
jest.mock('../ipc/index', () => ({ setupIpcHandlers: jest.fn() }))
jest.mock('../menu', () => ({ setupMenu: jest.fn() }))
jest.mock('../blackoutShortcut', () => ({
  BlackoutShortcut: jest.fn(() => ({ init: jest.fn(), set: jest.fn(), dispose: jest.fn() })),
}))
jest.mock('../accessoryKeyShortcuts', () => ({
  AccessoryKeyShortcuts: jest.fn(() => ({ init: jest.fn(), dispose: jest.fn() })),
}))

import { DmxPublisher } from '../../photonics-dmx/controllers/DmxPublisher'
import { MasterOutputState } from '../../photonics-dmx/controllers/MasterOutputState'
import { OutputFaultHold } from '../../photonics-dmx/controllers/OutputFaultHold'
import { OutputPacing } from '../../photonics-dmx/controllers/outputPacing'
import { SenderManager } from '../../photonics-dmx/controllers/SenderManager'
import { StrobeStateManager } from '../../photonics-dmx/controllers/StrobeStateManager'
import { noopRuntimeBroadcaster } from '../../photonics-dmx/runtime/broadcaster'
import { SacnSender } from '../../photonics-dmx/senders/SacnSender'
import { fakeSockets } from '../../photonics-dmx/tests/helpers/fakeUdpSocket'
import { createMockLightingConfig, rgbLight } from '../../photonics-dmx/tests/helpers/testFixtures'
import { waitFor } from '../../photonics-dmx/tests/helpers/waitFor'
import type { DmxRig, RGBIO } from '../../photonics-dmx/types'
import { Application } from '../application'

/** The controller graph's output side, real, for the one ControllerManager the app builds. */
let pacing: OutputPacing
let faultHold: OutputFaultHold
let senders: SenderManager
let publisher: DmxPublisher

jest.mock('../controllers/ControllerManager', () => ({
  ControllerManager: jest.fn(() => ({
    init: jest.fn(async () => {}),
    shutdown: jest.fn(async () => {}),
    getConfig: () => ({
      getPreference: jest.fn(),
      setRecoveryQueuedListener: jest.fn(),
      setUserLightsChangedListener: jest.fn(),
      settled: jest.fn(async () => {}),
    }),
    getAccessoryOutput: jest.fn(),
    getChainFanout: () => ({ outputPacing: pacing }),
    getSenderManager: () => senders,
    getFaultHold: () => faultHold,
  })),
}))

const rig: DmxRig = {
  id: 'rig-1',
  name: 'Rig',
  active: true,
  config: createMockLightingConfig({
    frontLights: [
      rgbLight({ id: 'front-1', channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 } }),
    ],
  }),
}

const LIT: RGBIO = { red: 255, green: 0, blue: 0, intensity: 255, opacity: 1, blendMode: 'replace' }

describe('Application power and session wiring', () => {
  let sacnSends: jest.SpiedFunction<SacnSender['send']>
  let application: Application

  /** The universe the sACN sender was last handed. */
  const lastFrame = (): Record<number, number> => sacnSends.mock.calls.at(-1)?.[0] ?? {}
  const isDark = (): boolean => {
    const frame = lastFrame()
    return Object.keys(frame).length === 512 && Object.values(frame).every((value) => value === 0)
  }
  const isLit = (): boolean => lastFrame()[2] === 255

  async function showLookOnSacn(): Promise<void> {
    await senders.enableSender('sacn', 'sacn', { sender: 'sacn', universe: 1 })
    publisher.publish(new Map([['front-1', LIT]]))
    await waitFor(isLit)
    expect(isLit()).toBe(true)
  }

  beforeEach(async () => {
    electronApp = fakeApp()
    powerMonitor = new EventEmitter()
    blocker = fakeBlocker()
    sacnSends = jest.spyOn(SacnSender.prototype, 'send')
    pacing = new OutputPacing()
    faultHold = new OutputFaultHold()
    senders = new SenderManager(
      { broadcaster: noopRuntimeBroadcaster(), hasReceivers: () => false },
      pacing,
    )
    publisher = new DmxPublisher(senders, null, new StrobeStateManager(), {
      faultHold,
      masterOutput: new MasterOutputState(),
      outputPacing: pacing,
    })
    publisher.updateActiveRigs([rig])
    application = new Application()
    await application.init()
  })

  afterEach(async () => {
    publisher.shutdown()
    await senders.disableAllSenders()
    fakeSockets.length = 0
    jest.restoreAllMocks()
  })

  it('keeps the machine awake while a wire sender is on', async () => {
    expect(blocker.held()).toEqual([])

    await senders.enableSender('sacn', 'sacn', { sender: 'sacn', universe: 1 })
    expect(blocker.held()).toEqual(['prevent-app-suspension'])

    await senders.disableSender('sacn')
    expect(blocker.held()).toEqual([])
  })

  it('holds the wire dark while the machine sleeps and shows the look on resume', async () => {
    await showLookOnSacn()

    powerMonitor.emit('suspend')
    expect(isDark()).toBe(true)

    powerMonitor.emit('resume')
    await waitFor(isLit)
    expect(isLit()).toBe(true)
  })

  it('counts a failed send from the wake on a sender manager rebuilt after start-up', async () => {
    senders = new SenderManager(
      { broadcaster: noopRuntimeBroadcaster(), hasReceivers: () => false },
      pacing,
    )
    const turnedOff: Array<string | undefined> = []
    senders.onSendError((error) => {
      if (error.shouldDisable) turnedOff.push(error.senderId)
    })
    await senders.enableSender('sacn', 'sacn', { sender: 'sacn', universe: 1 })
    let asleepMs = 0
    const now = performance.now.bind(performance)
    jest.spyOn(performance, 'now').mockImplementation(() => now() + asleepMs)
    const failure = new Error('send ENETUNREACH 239.255.0.1:5568')
    senders.reportFailedSend('sacn', failure)
    // The returning look's send fails at once as the hold lets go.
    faultHold.subscribe((held) => {
      if (!held) senders.reportFailedSend('sacn', failure)
    })

    powerMonitor.emit('suspend')
    asleepMs = 60_000
    powerMonitor.emit('resume')

    expect(turnedOff).toEqual([])
    expect(senders.getFailingRunErrors()).toEqual({ sacn: failure.message })
  })

  it('keeps the wire dark on resume while a fault holds the outputs', async () => {
    await showLookOnSacn()

    powerMonitor.emit('suspend')
    faultHold.setHeld(true)
    powerMonitor.emit('resume')
    await new Promise((resolve) => setTimeout(resolve, 50))

    expect(isDark()).toBe(true)
  })

  it('holds the wire dark and starts the shutdown when Windows ends the session', async () => {
    await showLookOnSacn()
    let darkAtShutdown = false
    const shutdown = jest.fn(() => {
      darkAtShutdown = isDark()
    })
    application.shutdownForSessionEnd = shutdown

    mainWindow.emit('query-session-end')

    expect(shutdown).toHaveBeenCalledTimes(1)
    expect(darkAtShutdown).toBe(true)
  })

  it('ends the session dark from a main window opened later, and only once', async () => {
    await showLookOnSacn()
    let darkAtShutdown = false
    const shutdown = jest.fn(() => {
      darkAtShutdown = isDark()
    })
    application.shutdownForSessionEnd = shutdown
    const firstMainWindow = mainWindow
    const popOut = openWindow()

    firstMainWindow.emit('closed')
    mainWindow = openWindow()
    mainWindow.emit('query-session-end')
    popOut.emit('session-end')

    expect(shutdown).toHaveBeenCalledTimes(1)
    expect(darkAtShutdown).toBe(true)
    expect(
      firstMainWindow.listenerCount('query-session-end') +
        firstMainWindow.listenerCount('session-end'),
    ).toBe(0)
  })

  it('ends the session dark from a pop-out left open after the main window closed', async () => {
    await showLookOnSacn()
    let darkAtShutdown = false
    const shutdown = jest.fn(() => {
      darkAtShutdown = isDark()
    })
    application.shutdownForSessionEnd = shutdown
    const popOut = openWindow()

    mainWindow.emit('closed')
    popOut.emit('query-session-end')

    expect(shutdown).toHaveBeenCalledTimes(1)
    expect(darkAtShutdown).toBe(true)
  })
})
