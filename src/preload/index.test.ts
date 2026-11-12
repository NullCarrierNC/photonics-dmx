import { beforeAll, describe, expect, it, jest } from '@jest/globals'

const exposeInMainWorld = jest.fn()
const ipcRenderer = {
  invoke: jest.fn((_channel: string, _data?: unknown) => Promise.resolve('ok')),
  send: jest.fn(),
  on: jest.fn(),
  removeListener: jest.fn(),
}
jest.mock('electron', () => ({ contextBridge: { exposeInMainWorld }, ipcRenderer }))

import type { IpcSendChannel } from '../shared/ipcTypes'
import {
  ALL_INVOKE_CHANNELS,
  ALL_SEND_CHANNELS,
  CHANNELS,
  CONFIG,
  CUE,
  EFFECTS,
  LIFECYCLE,
  LIGHT,
  NODE_CUES,
  RENDERER_RECEIVE,
  RENDERER_SEND,
  RIGS,
  SHELL,
  WINDOW,
} from '../shared/ipcChannels'

type PreloadApi = {
  invoke: (channel: string, data?: unknown) => Promise<unknown>
  send: (channel: string, data?: unknown) => void
  sendToMain: (channel: string, data?: unknown) => void
  receive: (channel: string, cb: (p: unknown) => void) => () => void
}

describe('preload IPC channel allowlist', () => {
  let api: PreloadApi

  beforeAll(async () => {
    // The preload only exposes when context-isolated (as it always is in production).
    Object.defineProperty(process, 'contextIsolated', { value: true, configurable: true })
    await import('./index')
    api = exposeInMainWorld.mock.calls[0]![1] as PreloadApi
  })

  it('forwards invoke on a known main channel', async () => {
    await expect(api.invoke(CHANNELS.GET_PREFS, undefined)).resolves.toBe('ok')
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(CHANNELS.GET_PREFS, undefined)
  })

  it('allows EVERY channel of EVERY group (groups share key names, so a key-merged set loses values)', async () => {
    const groups = { NODE_CUES, EFFECTS, RIGS, WINDOW, SHELL, LIFECYCLE, CUE, LIGHT, CONFIG }
    const sendOnly: readonly string[] = ALL_SEND_CHANNELS
    for (const [groupName, group] of Object.entries(groups)) {
      for (const channel of Object.values(group)) {
        // Completeness of the shared union constant...
        expect({ groupName, channel, allowed: ALL_INVOKE_CHANNELS.includes(channel) }).toEqual({
          groupName,
          channel,
          allowed: true,
        })
        // ...and of the live preload allowlist built from it, which leaves out the send channels.
        if (!sendOnly.includes(channel)) {
          await expect(api.invoke(channel, undefined)).resolves.toBe('ok')
        }
      }
    }
  })

  it('rejects invoke on every send-only channel without reaching ipcRenderer', async () => {
    ipcRenderer.invoke.mockClear()
    for (const channel of ALL_SEND_CHANNELS) {
      await expect(api.invoke(channel, undefined)).rejects.toThrow('Unknown IPC channel')
    }
    expect(ipcRenderer.invoke).not.toHaveBeenCalled()
  })

  it('rejects invoke on an unknown channel without reaching ipcRenderer', async () => {
    ipcRenderer.invoke.mockClear()
    await expect(api.invoke('evil:channel', {})).rejects.toThrow('Unknown IPC channel')
    expect(ipcRenderer.invoke).not.toHaveBeenCalled()
  })

  it('drops send on an invoke-only channel', () => {
    ipcRenderer.send.mockClear()
    api.send(CHANNELS.GET_PREFS, undefined)
    expect(ipcRenderer.send).not.toHaveBeenCalled()
  })

  it('forwards send on every fire-and-forget channel', () => {
    for (const channel of ALL_SEND_CHANNELS) {
      ipcRenderer.send.mockClear()
      api.send(channel, undefined)
      expect(ipcRenderer.send).toHaveBeenCalledWith(channel, undefined)
    }
  })

  it('lists every channel the send map types, and nothing else', () => {
    type Listed = (typeof ALL_SEND_CHANNELS)[number]
    type Complete = [IpcSendChannel] extends [Listed]
      ? [Listed] extends [IpcSendChannel]
        ? true
        : false
      : false
    const complete: Complete = true
    expect(complete).toBe(true)
  })

  it('drops send / sendToMain on unknown channels', () => {
    ipcRenderer.send.mockClear()
    api.send('evil:send', {})
    api.sendToMain('evil:sendToMain', {})
    expect(ipcRenderer.send).not.toHaveBeenCalled()

    api.sendToMain(RENDERER_SEND.AUDIO_DATA, {})
    expect(ipcRenderer.send).toHaveBeenCalledWith(RENDERER_SEND.AUDIO_DATA, {})
  })

  it('forwards sendToMain on the log channel', () => {
    ipcRenderer.send.mockClear()
    const entry = { level: 'error', scope: 'App', message: 'boom', details: [] }

    api.sendToMain(RENDERER_SEND.LOG_ENTRY, entry)

    expect(ipcRenderer.send).toHaveBeenCalledWith(RENDERER_SEND.LOG_ENTRY, entry)
  })

  it('subscribes on a known event channel but no-ops (no listener) on an unknown one', () => {
    ipcRenderer.on.mockClear()
    const cleanupBad = api.receive('evil:event', () => {})
    expect(ipcRenderer.on).not.toHaveBeenCalled()
    expect(typeof cleanupBad).toBe('function') // still returns a usable cleanup

    api.receive(RENDERER_RECEIVE.YARG_ERROR, () => {})
    expect(ipcRenderer.on).toHaveBeenCalled()
  })
})
