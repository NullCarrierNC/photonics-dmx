import { describe, expect, it, jest } from '@jest/globals'

jest.mock('electron', () => ({
  ipcMain: {},
  BrowserWindow: jest.fn(),
  shell: { openExternal: jest.fn() },
  screen: { getAllDisplays: jest.fn(() => []), getPrimaryDisplay: jest.fn() },
}))
jest.mock('@electron-toolkit/utils', () => ({ is: { dev: false } }))

import type { IpcMain } from 'electron'
import { setupWindowHandlers } from '../../ipc/window-handlers'
import type { WindowManager } from '../../WindowManager'
import { RENDERER_SEND, WINDOW } from '../../../shared/ipcChannels'
import { eventFromPage, rendererEvent } from '../helpers/rendererEvent'

function registered() {
  const windowManager = {
    openCueEditorWindow: jest.fn(),
    openAudioPreviewWindow: jest.fn(),
    openDmxPreviewWindow: jest.fn(),
    closeDmxPreviewWindow: jest.fn(),
    closeAudioPreviewWindow: jest.fn(),
    popOutWindows: jest.fn(() => ({ dmxPreview: true, audioPreview: false })),
    setUnsavedChanges: jest.fn(),
  }
  const handlers = new Map<string, (event: unknown, payload?: unknown) => Promise<unknown>>()
  const listeners = new Map<string, (event: unknown, payload?: unknown) => void>()
  const ipcMain = {
    handle: (channel: string, fn: (event: unknown, payload?: unknown) => Promise<unknown>) =>
      handlers.set(channel, fn),
    on: (channel: string, fn: (event: unknown, payload?: unknown) => void) =>
      listeners.set(channel, fn),
  }
  setupWindowHandlers(ipcMain as unknown as IpcMain, windowManager as unknown as WindowManager)
  const invoke = (channel: string) => handlers.get(channel)!(rendererEvent(), undefined)
  const send = (channel: string, sender: unknown, payload: unknown) =>
    listeners.get(channel)!(rendererEvent({ sender }), payload)
  const sendFrom = (url: string, channel: string, sender: unknown, payload: unknown) =>
    listeners.get(channel)!(eventFromPage(url, { sender }), payload)
  return { invoke, send, sendFrom, windowManager }
}

describe('window IPC', () => {
  it.each([
    [WINDOW.OPEN_CUE_EDITOR, 'openCueEditorWindow'],
    [WINDOW.OPEN_AUDIO_PREVIEW, 'openAudioPreviewWindow'],
    [WINDOW.OPEN_DMX_PREVIEW, 'openDmxPreviewWindow'],
  ] as const)('%s opens its window', async (channel, open) => {
    const { invoke, windowManager } = registered()

    await expect(invoke(channel)).resolves.toEqual({ success: true })
    expect(windowManager[open]).toHaveBeenCalledTimes(1)
  })

  it.each([
    [WINDOW.OPEN_CUE_EDITOR, 'openCueEditorWindow'],
    [WINDOW.OPEN_AUDIO_PREVIEW, 'openAudioPreviewWindow'],
    [WINDOW.OPEN_DMX_PREVIEW, 'openDmxPreviewWindow'],
  ] as const)('%s answers with the reason when the window cannot open', async (channel, open) => {
    const { invoke, windowManager } = registered()
    windowManager[open].mockImplementation(() => {
      throw new Error('display gone')
    })

    await expect(invoke(channel)).resolves.toEqual({ success: false, error: 'display gone' })
  })

  it.each([
    [WINDOW.CLOSE_DMX_PREVIEW, 'closeDmxPreviewWindow'],
    [WINDOW.CLOSE_AUDIO_PREVIEW, 'closeAudioPreviewWindow'],
  ] as const)('%s closes its window', async (channel, close) => {
    const { invoke, windowManager } = registered()

    await expect(invoke(channel)).resolves.toEqual({ success: true })
    expect(windowManager[close]).toHaveBeenCalledTimes(1)
  })

  it('answers which pop-outs are open', async () => {
    const { invoke } = registered()

    await expect(invoke(WINDOW.GET_POP_OUTS)).resolves.toEqual({
      dmxPreview: true,
      audioPreview: false,
    })
  })

  it('records what a page reports about its unsaved changes', () => {
    const { send, windowManager } = registered()
    const page = { id: 7 }

    send(RENDERER_SEND.UNSAVED_CHANGES, page, true)
    send(RENDERER_SEND.UNSAVED_CHANGES, page, false)

    expect(windowManager.setUnsavedChanges.mock.calls).toEqual([
      [page, true],
      [page, false],
    ])
  })

  it('ignores an unsaved-changes report from a page of another origin', () => {
    const { sendFrom, windowManager } = registered()

    sendFrom('https://example.com/', RENDERER_SEND.UNSAVED_CHANGES, { id: 7 }, true)

    expect(windowManager.setUnsavedChanges).not.toHaveBeenCalled()
  })

  it('ignores an unsaved-changes report that is not a boolean', () => {
    const { send, windowManager } = registered()

    send(RENDERER_SEND.UNSAVED_CHANGES, { id: 7 }, 'yes')

    expect(windowManager.setUnsavedChanges).not.toHaveBeenCalled()
  })
})
