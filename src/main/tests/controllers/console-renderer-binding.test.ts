/**
 * Console mode holds DMX output in manual mode, and only the page that opened it turns it off.
 * These cover what happens when that page reloads, navigates or stops running.
 */
import { describe, expect, it, jest } from '@jest/globals'
import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { bindConsoleModeToRenderer } from '../../controllers/consoleRendererBinding'
import { denyNavigation, reloadPage, routePage } from '../helpers/pageNavigation'
import { ConsoleModeController } from '../../controllers/ConsoleModeController'
import type { ConfigurationManager } from '../../../services/configuration/ConfigurationManager'

function fakeWebContents(): { emitter: EventEmitter; webContents: WebContents } {
  const emitter = new EventEmitter()
  return { emitter, webContents: emitter as unknown as WebContents }
}

describe('console mode follows the page that opened it', () => {
  it('leaves console mode when the page reloads', async () => {
    const disable = jest.fn(async () => ({ success: true }))
    const { emitter, webContents } = fakeWebContents()
    bindConsoleModeToRenderer(webContents, disable)

    reloadPage(emitter)

    expect(disable).toHaveBeenCalledTimes(1)
  })

  it('leaves console mode when the page closes', async () => {
    const disable = jest.fn(async () => ({ success: true }))
    const { emitter, webContents } = fakeWebContents()
    bindConsoleModeToRenderer(webContents, disable)

    emitter.emit('destroyed')

    expect(disable).toHaveBeenCalledTimes(1)
  })

  it('leaves console mode when the renderer process stops', async () => {
    const disable = jest.fn(async () => ({ success: true }))
    const { emitter, webContents } = fakeWebContents()
    bindConsoleModeToRenderer(webContents, disable)

    emitter.emit('render-process-gone', {}, { reason: 'crashed' })

    expect(disable).toHaveBeenCalledTimes(1)
  })

  it('stays in console mode while the page routes within itself', async () => {
    const disable = jest.fn(async () => ({ success: true }))
    const { emitter, webContents } = fakeWebContents()
    bindConsoleModeToRenderer(webContents, disable)

    routePage(emitter)

    expect(disable).not.toHaveBeenCalled()
  })

  it('stays in console mode when the page starts a navigation the app denies', async () => {
    const disable = jest.fn(async () => ({ success: true }))
    const { emitter, webContents } = fakeWebContents()
    bindConsoleModeToRenderer(webContents, disable)

    denyNavigation(emitter)

    expect(disable).not.toHaveBeenCalled()
  })

  it('disables once when the page navigates and then closes', async () => {
    const disable = jest.fn(async () => ({ success: true }))
    const { emitter, webContents } = fakeWebContents()
    bindConsoleModeToRenderer(webContents, disable)

    reloadPage(emitter)
    emitter.emit('destroyed')

    expect(disable).toHaveBeenCalledTimes(1)
  })

  it('stops listening to the page once it has left console mode', () => {
    const { emitter, webContents } = fakeWebContents()
    bindConsoleModeToRenderer(webContents, async () => ({ success: true }))

    reloadPage(emitter)

    for (const event of ['did-navigate', 'destroyed', 'render-process-gone']) {
      expect({ event, listeners: emitter.listenerCount(event) }).toEqual({ event, listeners: 0 })
    }
  })

  it('takes DMX output back off the manual buffer when the page reloads', async () => {
    const setManualBuffer = jest.fn()
    const clearManualBuffer = jest.fn()
    const consoleMode = new ConsoleModeController({
      getConfig: () => ({ getDmxRig: () => ({ id: 'rig-1' }) }) as unknown as ConfigurationManager,
      ensureInitialized: async () => {},
      getDmxPublisher: () => ({
        setManualBuffer,
        clearManualBuffer,
        releaseManualBuffer: jest.fn(),
      }),
      getListenerSnapshot: () => ({ yarg: false, rb3: false }),
      getIsAudioEnabled: () => false,
      getLifecyclePhase: () => 'consoleMode',
      pauseYarg: async () => {},
      pauseRb3: async () => {},
      pauseAudio: async () => {},
      restartControllers: async () => {},
      announceConsoleLeft: () => {},
      announceConsoleActive: () => {},
    })
    await consoleMode.enableConsoleMode('rig-1')
    expect(setManualBuffer).toHaveBeenCalled()

    const { emitter, webContents } = fakeWebContents()
    bindConsoleModeToRenderer(webContents, () => consoleMode.disableConsoleMode())
    reloadPage(emitter)
    await Promise.resolve()

    expect(clearManualBuffer).toHaveBeenCalled()
    expect(consoleMode.getConsoleRestore()).toBeNull()
  })
})
