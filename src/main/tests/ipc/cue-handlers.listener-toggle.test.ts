import { beforeEach, describe, it, expect, jest } from '@jest/globals'
import { EventEmitter } from 'events'

jest.mock('../../utils/windowUtils', () => ({ sendToAllWindows: jest.fn() }))

import { setupCueHandlers } from '../../ipc/cue-handlers'
import { sendToAllWindows } from '../../utils/windowUtils'
import { CUE, RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import { eventFromPage, rendererEvent } from '../helpers/rendererEvent'
import { reloadPage, routePage } from '../helpers/pageNavigation'

type OnHandler = (event: unknown, ...args: unknown[]) => void

type InvokeHandler = (event: unknown, ...args: unknown[]) => Promise<unknown>

const SWITCHES = [
  [CUE.YARG_LISTENER_ENABLED, 'enableYarg'],
  [CUE.YARG_LISTENER_DISABLED, 'disableYarg'],
  [CUE.RB3E_LISTENER_ENABLED, 'enableRb3'],
  [CUE.RB3E_LISTENER_DISABLED, 'disableRb3'],
] as const

describe('setupCueHandlers listener switches', () => {
  beforeEach(() => {
    jest.mocked(sendToAllWindows).mockClear()
  })

  function setup(change: () => Promise<unknown>) {
    const handlers = new Map<string, InvokeHandler>()
    const ipcMain = {
      on: jest.fn(),
      handle: (channel: string, fn: InvokeHandler) => handlers.set(channel, fn),
    }
    const controllerManager = {
      enableYarg: jest.fn(change),
      disableYarg: jest.fn(change),
      enableRb3: jest.fn(change),
      disableRb3: jest.fn(change),
    }
    setupCueHandlers(ipcMain as never, controllerManager as never)
    return { handlers, controllerManager }
  }

  it.each(SWITCHES)('answers %s once the change is done', async (channel, method) => {
    const { handlers, controllerManager } = setup(async () => ({ success: true }))

    await expect(handlers.get(channel)!(rendererEvent())).resolves.toEqual({ success: true })
    expect(controllerManager[method]).toHaveBeenCalledTimes(1)
  })

  it.each([CUE.YARG_LISTENER_ENABLED, CUE.RB3E_LISTENER_ENABLED])(
    'answers %s with the failure of a listener that could not start',
    async (channel) => {
      const failure = { success: false, error: 'The network port is already in use.' }
      const { handlers } = setup(async () => failure)

      await expect(handlers.get(channel)!(rendererEvent())).resolves.toEqual(failure)
    },
  )

  it.each(SWITCHES.map(([channel]) => channel))(
    'answers a refused %s as a failure',
    async (channel) => {
      const { handlers } = setup(async () => {
        throw new Error('Lifecycle is shutting down')
      })

      await expect(handlers.get(channel)!(rendererEvent())).resolves.toMatchObject({
        success: false,
        error: expect.stringContaining('shutting down'),
      })
    },
  )

  it.each([
    [CUE.YARG_LISTENER_ENABLED, RENDERER_RECEIVE.YARG_ERROR],
    [CUE.RB3E_LISTENER_ENABLED, RENDERER_RECEIVE.RB3_ERROR],
  ])('tells every window why %s refused to start', async (channel, errorChannel) => {
    const { handlers } = setup(async () => {
      throw new Error('Close the DMX Console before enabling an input.')
    })

    await handlers.get(channel)!(rendererEvent())

    expect(sendToAllWindows).toHaveBeenCalledWith(errorChannel, {
      type: 'start-refused',
      message: 'Close the DMX Console before enabling an input.',
      autoDisabled: true,
    })
  })

  it.each([CUE.YARG_LISTENER_ENABLED, CUE.RB3E_LISTENER_ENABLED])(
    'leaves a listener that could not start for %s to report its own failure',
    async (channel) => {
      const { handlers } = setup(async () => ({ success: false, error: 'Port in use.' }))

      await handlers.get(channel)!(rendererEvent())

      expect(sendToAllWindows).not.toHaveBeenCalled()
    },
  )
})

describe('setupCueHandlers cue-data mirror', () => {
  function setup() {
    const onHandlers = new Map<string, OnHandler>()
    const ipcMain = {
      on: (channel: string, fn: OnHandler) => onHandlers.set(channel, fn),
      handle: jest.fn(),
    }
    const cueEvents = new EventEmitter()
    const controllerManager = {
      getListenerLifecycle: () => ({
        yargRb3: {
          onCueHandled: (fn: () => void) => {
            cueEvents.on('cueHandled', fn)
            return () => cueEvents.off('cueHandled', fn)
          },
        },
      }),
    }
    setupCueHandlers(ipcMain as never, controllerManager as never)
    const setListen = onHandlers.get(CUE.SET_LISTEN_CUE_DATA)!
    const windowEvent = (id: number) =>
      rendererEvent({ sender: Object.assign(new EventEmitter(), { id }) })
    return { setListen, cueEvents, windowEvent }
  }

  it('keeps one subscription however often a window asks, and one request stops it', () => {
    const { setListen, cueEvents, windowEvent } = setup()
    const window = windowEvent(1)

    setListen(window, true)
    setListen(window, true)
    expect(cueEvents.listenerCount('cueHandled')).toBe(1)

    setListen(window, false)
    expect(cueEvents.listenerCount('cueHandled')).toBe(0)
  })

  it('keeps mirroring for one window after another stops', () => {
    const { setListen, cueEvents, windowEvent } = setup()
    const first = windowEvent(1)
    const second = windowEvent(2)

    setListen(first, true)
    setListen(second, true)
    setListen(first, false)
    expect(cueEvents.listenerCount('cueHandled')).toBe(1)

    setListen(second, false)
    expect(cueEvents.listenerCount('cueHandled')).toBe(0)
  })

  it('leaves the mirror off for a page of another origin', () => {
    const { setListen, cueEvents } = setup()

    setListen(
      eventFromPage('https://example.com/', {
        sender: Object.assign(new EventEmitter(), { id: 1 }),
      }),
      true,
    )

    expect(cueEvents.listenerCount('cueHandled')).toBe(0)
  })

  it('stops mirroring for a window that closes', () => {
    const { setListen, cueEvents, windowEvent } = setup()
    const window = windowEvent(1)

    setListen(window, true)
    window.sender.emit('destroyed')

    expect(cueEvents.listenerCount('cueHandled')).toBe(0)
  })

  it('stops mirroring for a page that reloads, and follows the new page when it asks', () => {
    const { setListen, cueEvents, windowEvent } = setup()
    const window = windowEvent(1)

    setListen(window, true)
    reloadPage(window.sender)
    expect(cueEvents.listenerCount('cueHandled')).toBe(0)

    setListen(window, true)
    reloadPage(window.sender)
    expect(cueEvents.listenerCount('cueHandled')).toBe(0)
  })

  it('keeps mirroring while the page routes within itself', () => {
    const { setListen, cueEvents, windowEvent } = setup()
    const window = windowEvent(1)

    setListen(window, true)
    routePage(window.sender)

    expect(cueEvents.listenerCount('cueHandled')).toBe(1)
  })
})
