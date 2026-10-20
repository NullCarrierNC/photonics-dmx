import { describe, expect, it, jest } from '@jest/globals'

jest.mock('electron', () => ({ ipcMain: {} }))

import type { IpcMain } from 'electron'
import { setupLifecycleHandlers } from '../../ipc/lifecycle-handlers'
import type { ControllerManager } from '../../controllers/ControllerManager'
import type { LifecyclePhase } from '../../../shared/ipcTypes'
import { LIFECYCLE } from '../../../shared/ipcChannels'
import { calledFromRenderer } from '../helpers/rendererEvent'

function registered(manager: { phase?: LifecyclePhase; retry?: () => Promise<void> }) {
  const retryInit = jest.fn(manager.retry ?? (async () => {}))
  const controllerManager = {
    getLifecyclePhase: () => manager.phase ?? 'running',
    retryInit,
  }
  const handlers = new Map<string, (event: unknown, payload?: unknown) => Promise<unknown>>()
  const ipcMain = {
    handle: (channel: string, fn: (event: unknown, payload?: unknown) => Promise<unknown>) =>
      handlers.set(channel, calledFromRenderer(fn)),
  }
  setupLifecycleHandlers(
    ipcMain as unknown as IpcMain,
    controllerManager as unknown as ControllerManager,
  )
  const invoke = (channel: string) => handlers.get(channel)!({}, undefined)
  return { invoke, retryInit }
}

describe('lifecycle IPC', () => {
  it('answers the phase the controllers are in', async () => {
    const { invoke } = registered({ phase: 'failed' })

    await expect(invoke(LIFECYCLE.GET_PHASE)).resolves.toBe('failed')
  })

  it('answers a retry that brings the controllers back', async () => {
    const { invoke, retryInit } = registered({})

    await expect(invoke(LIFECYCLE.RETRY_INIT)).resolves.toEqual({ success: true })
    expect(retryInit).toHaveBeenCalledTimes(1)
  })

  it('answers a failed retry with the reason', async () => {
    const { invoke } = registered({
      retry: () => Promise.reject(new Error('rig file unreadable')),
    })

    await expect(invoke(LIFECYCLE.RETRY_INIT)).resolves.toEqual({
      success: false,
      error: 'rig file unreadable',
    })
  })
})
