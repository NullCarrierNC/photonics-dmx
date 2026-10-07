/**
 * The registration wrapper every invoke handler goes through.
 *
 * A handler that throws must answer the renderer with a failure rather than rejecting its invoke,
 * because a rejected invoke reaches the renderer as an unhandled rejection and the UI sees nothing.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'

const mockApp = { isPackaged: true }
jest.mock('electron', () => ({ app: mockApp }))

import { handleInvoke } from '../../ipc/handleInvoke'
import type { Logger } from '../../../shared/logger'
import { eventFromPage, rendererEvent } from '../helpers/rendererEvent'
import type { IpcMain } from 'electron'

type Registered = (event: unknown, ...args: unknown[]) => Promise<unknown>

function registrar(): { ipcMain: IpcMain; handlers: Record<string, Registered> } {
  const handlers: Record<string, Registered> = {}
  const handle = jest.fn((channel: string, handler: Registered) => {
    handlers[channel] = handler
  })
  return { ipcMain: { handle } as unknown as IpcMain, handlers }
}

const silentLog = (): Logger => ({
  debug: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
})

describe('handleInvoke', () => {
  let log: Logger

  beforeEach(() => {
    log = silentLog()
  })

  it('passes the event and every argument through to the handler', async () => {
    const { ipcMain, handlers } = registrar()
    const body = jest.fn((..._args: unknown[]) => 'answered')
    handleInvoke(ipcMain, 'test:channel', log, body as never)

    const event = rendererEvent({ sender: 'renderer' })
    await expect(handlers['test:channel'](event, 'a', 2)).resolves.toBe('answered')
    expect(body).toHaveBeenCalledWith(event, 'a', 2)
  })

  it('answers with a failure when the handler throws', async () => {
    const { ipcMain, handlers } = registrar()
    handleInvoke(ipcMain, 'test:channel', log, () => {
      throw new Error('loader is not initialized')
    })

    await expect(handlers['test:channel'](rendererEvent())).resolves.toEqual({
      success: false,
      error: 'loader is not initialized',
    })
  })

  it('answers with a failure when the handler rejects', async () => {
    const { ipcMain, handlers } = registrar()
    handleInvoke(ipcMain, 'test:channel', log, async () => {
      throw new Error('the file went away')
    })

    await expect(handlers['test:channel'](rendererEvent())).resolves.toEqual({
      success: false,
      error: 'the file went away',
    })
  })

  it('names the channel when it reports the failure', async () => {
    const { ipcMain, handlers } = registrar()
    handleInvoke(ipcMain, 'effects:read', log, () => {
      throw new Error('boom')
    })

    await handlers['effects:read'](rendererEvent())

    expect(log.error).toHaveBeenCalledWith('effects:read failed:', expect.any(Error))
  })

  it('leaves an expected failure the handler returned alone', async () => {
    const { ipcMain, handlers } = registrar()
    handleInvoke(ipcMain, 'test:channel', log, () => ({
      success: false,
      error: 'Invalid payload',
    }))

    await expect(handlers['test:channel'](rendererEvent())).resolves.toEqual({
      success: false,
      error: 'Invalid payload',
    })
    expect(log.error).not.toHaveBeenCalled()
  })

  describe('the sender', () => {
    const DEV_SERVER = 'http://localhost:5173'

    afterEach(() => {
      mockApp.isPackaged = true
      jest.restoreAllMocks()
    })

    function registered(): { call: (event: unknown) => Promise<unknown>; body: jest.Mock } {
      const { ipcMain, handlers } = registrar()
      const body = jest.fn(() => 'answered')
      handleInvoke(ipcMain, 'test:channel', log, body)
      return { call: (event) => handlers['test:channel'](event), body }
    }

    it('answers a page the renderer scheme serves', async () => {
      const { call } = registered()

      await expect(
        call(eventFromPage('photonics://renderer/index.html?window=cueEditor')),
      ).resolves.toBe('answered')
    })

    it.each([
      ['another origin', 'https://example.com/'],
      ['another host on the renderer scheme', 'photonics://elsewhere/index.html'],
      ['a local file', 'file:///index.html'],
      ['the dev server outside development', 'http://localhost:5173/'],
    ])('refuses a frame showing %s', async (_label, url) => {
      const { call, body } = registered()

      await expect(call(eventFromPage(url))).resolves.toEqual({
        success: false,
        error: expect.stringContaining('test:channel'),
      })
      expect(body).not.toHaveBeenCalled()
      expect(log.warn).toHaveBeenCalled()
    })

    it('refuses an event whose frame has gone', async () => {
      const { call, body } = registered()

      await expect(call({ senderFrame: null })).resolves.toMatchObject({ success: false })
      expect(body).not.toHaveBeenCalled()
    })

    it('answers the dev server page while developing', async () => {
      mockApp.isPackaged = false
      jest.replaceProperty(process, 'env', { ...process.env, ELECTRON_RENDERER_URL: DEV_SERVER })
      const { call } = registered()

      await expect(call(eventFromPage(`${DEV_SERVER}/?window=audioPreview`))).resolves.toBe(
        'answered',
      )
      await expect(call(eventFromPage('http://localhost:5174/'))).resolves.toMatchObject({
        success: false,
      })
    })
  })
})
