/**
 * IPC tests for setupSenderHandlers (SENDER_ENABLE / SENDER_DISABLE).
 */
import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { LIGHT, RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import { setupSenderHandlers } from '../../ipc/sender-handlers'
import { validateSenderEnablePayload } from '../../ipc/inputValidation'
import { sendToAllWindows } from '../../utils/windowUtils'
import type { SenderConfig } from '../../../photonics-dmx/types'
import { calledFromRenderer } from '../helpers/rendererEvent'

const mockIpcMain = {
  handle: jest.fn() as jest.MockedFunction<(...args: unknown[]) => void>,
  on: jest.fn() as jest.MockedFunction<(...args: unknown[]) => void>,
}

const enableSender = jest.fn<() => Promise<void>>()
const disableSender = jest.fn<(id: string) => Promise<void>>()
const restartSender = jest.fn<(id: string, config: SenderConfig) => Promise<void>>()
const isSenderEnabled = jest.fn<() => boolean>()
const getEnabledSenders = jest.fn<() => string[]>()

const mockSenderManager = {
  enableSender,
  disableSender,
  isSenderEnabled,
  getEnabledSenders,
  restartSender,
  disableAllSenders: jest.fn(),
}

const mockControllerManager = {
  runSenderOp: <T>(op: (senders: typeof mockSenderManager) => Promise<T>) => op(mockSenderManager),
}

jest.mock('electron', () => ({
  get ipcMain() {
    return mockIpcMain
  },
}))

jest.mock('../../utils/windowUtils', () => ({
  sendToAllWindows: jest.fn(),
}))

jest.mock('../../ipc/inputValidation', () => ({
  ...jest.requireActual<typeof import('../../ipc/inputValidation')>('../../ipc/inputValidation'),
  validateSenderEnablePayload: jest.fn(),
}))

const validateEnable = validateSenderEnablePayload as jest.MockedFunction<
  typeof validateSenderEnablePayload
>

function getHandler(channel: string) {
  const calls = (mockIpcMain.handle as jest.Mock).mock.calls
  for (let i = calls.length - 1; i >= 0; i--) {
    if (calls[i][0] === channel) {
      return calledFromRenderer(calls[i][1] as (e: unknown, d: unknown) => Promise<unknown>)
    }
  }
  throw new Error(`no handler for ${channel}`)
}

describe('setupSenderHandlers', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    enableSender.mockResolvedValue(undefined)
    disableSender.mockResolvedValue(undefined)
    restartSender.mockResolvedValue(undefined)
    isSenderEnabled.mockReturnValue(false)
    getEnabledSenders.mockReturnValue([])
  })

  it('SENDER_ENABLE returns validation error and sends SENDER_ERROR on bad payload', async () => {
    setupSenderHandlers(mockIpcMain, mockControllerManager as any)
    validateEnable.mockReturnValue({ ok: false, error: 'nope' })

    const h = getHandler(LIGHT.SENDER_ENABLE)
    const r = (await h(null, {})) as { success: boolean; error: string }

    expect(r).toEqual({ success: false, error: 'nope' })
    expect(sendToAllWindows).toHaveBeenCalledWith(RENDERER_RECEIVE.SENDER_ERROR, 'nope')
    expect(enableSender).not.toHaveBeenCalled()
  })

  it('SENDER_ENABLE names the sender when a rejected payload still identifies one', async () => {
    setupSenderHandlers(mockIpcMain, mockControllerManager as any)
    validateEnable.mockReturnValue({ ok: false, error: 'Invalid universe' })

    const h = getHandler(LIGHT.SENDER_ENABLE)
    await h(null, { sender: 'sacn', universe: -1 })

    expect(sendToAllWindows).toHaveBeenCalledWith(RENDERER_RECEIVE.SENDER_START_FAILED, {
      sender: 'sacn',
      error: 'Invalid universe',
    })
  })

  it('SENDER_ENABLE names no sender when the rejected payload identifies none', async () => {
    setupSenderHandlers(mockIpcMain, mockControllerManager as any)
    validateEnable.mockReturnValue({ ok: false, error: 'Sender name is required' })

    const h = getHandler(LIGHT.SENDER_ENABLE)
    await h(null, { sender: 'not-a-sender' })

    expect(sendToAllWindows).not.toHaveBeenCalledWith(
      RENDERER_RECEIVE.SENDER_START_FAILED,
      expect.anything(),
    )
  })

  it('SENDER_ENABLE returns success when sender already enabled (idempotent)', async () => {
    setupSenderHandlers(mockIpcMain, mockControllerManager as any)
    validateEnable.mockReturnValue({ ok: true, value: { sender: 'sacn' } } as any)
    isSenderEnabled.mockReturnValue(true)

    const h = getHandler(LIGHT.SENDER_ENABLE)
    const r = (await h(null, {})) as { success: boolean }

    expect(r).toEqual({ success: true })
    expect(enableSender).not.toHaveBeenCalled()
  })

  it('SENDER_ENABLE sends SENDER_START_FAILED and returns error on enable failure', async () => {
    setupSenderHandlers(mockIpcMain, mockControllerManager as any)
    validateEnable.mockReturnValue({ ok: true, value: { sender: 'sacn' } } as any)
    isSenderEnabled.mockReturnValue(false)
    enableSender.mockRejectedValue(new Error('bang'))

    const h = getHandler(LIGHT.SENDER_ENABLE)
    const r = (await h(null, {})) as { success: boolean; error: string }

    expect(r).toEqual({ success: false, error: 'bang' })
    expect(sendToAllWindows).toHaveBeenCalledWith(RENDERER_RECEIVE.SENDER_START_FAILED, {
      sender: 'sacn',
      error: 'bang',
    })
  })

  it('SENDER_DISABLE returns error for invalid sender id', async () => {
    setupSenderHandlers(mockIpcMain, mockControllerManager as any)
    const h = getHandler(LIGHT.SENDER_DISABLE)
    const r = (await h(null, { sender: 1 })) as { success: boolean; error: string }
    /* validateSenderId rejects non-string */
    expect(r.success).toBe(false)
    expect(typeof r.error).toBe('string')
  })

  describe('UPDATE_SACN_CONFIG', () => {
    it('returns validation error when payload fails validateSenderEnablePayload', async () => {
      setupSenderHandlers(mockIpcMain, mockControllerManager as any)
      validateEnable.mockReturnValue({ ok: false, error: 'bad sacn' })

      const h = getHandler(LIGHT.UPDATE_SACN_CONFIG)
      const r = (await h(null, { universe: 1 })) as { success: boolean; error?: string }

      expect(r).toEqual({ success: false, error: 'bad sacn' })
      expect(restartSender).not.toHaveBeenCalled()
    })

    it('restarts sACN when sender is enabled', async () => {
      setupSenderHandlers(mockIpcMain, mockControllerManager as any)
      const validated = {
        sender: 'sacn' as const,
        universe: 2,
        maxOutputRate: 40,
        minRefreshRate: 40,
      }
      validateEnable.mockReturnValue({ ok: true, value: validated })
      getEnabledSenders.mockReturnValue(['sacn'])

      const h = getHandler(LIGHT.UPDATE_SACN_CONFIG)
      const r = (await h(null, { universe: 2 })) as { success: boolean }

      expect(r).toEqual({ success: true })
      expect(restartSender).toHaveBeenCalledTimes(1)
      expect(restartSender).toHaveBeenCalledWith('sacn', validated)
    })

    it('tells the renderer when the restart leaves sACN off', async () => {
      setupSenderHandlers(mockIpcMain, mockControllerManager as any)
      validateEnable.mockReturnValue({
        ok: true,
        value: { sender: 'sacn' as const, universe: 2 },
      })
      getEnabledSenders.mockReturnValue(['sacn'])
      restartSender.mockRejectedValueOnce(new Error('universe must be between 1-63999'))

      const h = getHandler(LIGHT.UPDATE_SACN_CONFIG)
      const r = (await h(null, { universe: 2 })) as { success: boolean; error?: string }

      expect(r.success).toBe(false)
      expect(r.error).toContain('universe must be between 1-63999')
      expect(sendToAllWindows).toHaveBeenCalledWith(RENDERER_RECEIVE.SENDER_START_FAILED, {
        sender: 'sacn',
        error: expect.stringContaining('universe must be between 1-63999'),
      })
    })

    it('does not restart when sACN is not enabled', async () => {
      setupSenderHandlers(mockIpcMain, mockControllerManager as any)
      validateEnable.mockReturnValue({
        ok: true,
        value: { sender: 'sacn' as const, universe: 3 },
      })
      getEnabledSenders.mockReturnValue([])

      const h = getHandler(LIGHT.UPDATE_SACN_CONFIG)
      const r = (await h(null, { universe: 3 })) as { success: boolean }

      expect(r).toEqual({ success: true })
      expect(restartSender).not.toHaveBeenCalled()
    })
  })

  describe('UPDATE_ARTNET_CONFIG', () => {
    it('returns validation error when payload fails validateSenderEnablePayload', async () => {
      setupSenderHandlers(mockIpcMain, mockControllerManager as any)
      validateEnable.mockReturnValue({ ok: false, error: 'bad artnet' })

      const h = getHandler(LIGHT.UPDATE_ARTNET_CONFIG)
      const r = (await h(null, { host: '127.0.0.1' })) as { success: boolean; error?: string }

      expect(r).toEqual({ success: false, error: 'bad artnet' })
      expect(restartSender).not.toHaveBeenCalled()
    })

    it('restarts Art-Net when sender is enabled', async () => {
      setupSenderHandlers(mockIpcMain, mockControllerManager as any)
      const validated = {
        sender: 'artnet' as const,
        host: '127.0.0.1',
        universe: 1,
        net: 0,
        subnet: 0,
        port: 6454,
        maxOutputRate: 40,
        base_refresh_interval: 25,
      }
      validateEnable.mockReturnValue({ ok: true, value: validated })
      getEnabledSenders.mockReturnValue(['artnet'])

      const h = getHandler(LIGHT.UPDATE_ARTNET_CONFIG)
      const r = (await h(null, {
        host: '127.0.0.1',
        universe: 1,
        net: 0,
        subnet: 0,
        port: 6454,
      })) as { success: boolean }

      expect(r).toEqual({ success: true })
      expect(restartSender).toHaveBeenCalledTimes(1)
      expect(restartSender).toHaveBeenCalledWith('artnet', validated)
    })

    it('does not restart when Art-Net is not enabled', async () => {
      setupSenderHandlers(mockIpcMain, mockControllerManager as any)
      validateEnable.mockReturnValue({
        ok: true,
        value: {
          sender: 'artnet' as const,
          host: '127.0.0.1',
          universe: 1,
          net: 0,
          subnet: 0,
          port: 6454,
        },
      })
      getEnabledSenders.mockReturnValue([])

      const h = getHandler(LIGHT.UPDATE_ARTNET_CONFIG)
      const r = (await h(null, {
        host: '127.0.0.1',
        universe: 1,
        net: 0,
        subnet: 0,
        port: 6454,
      })) as { success: boolean }

      expect(r).toEqual({ success: true })
      expect(restartSender).not.toHaveBeenCalled()
    })
  })

  describe('UPDATE_ENTTEC_CONFIG', () => {
    const realValidate = jest.requireActual<typeof import('../../ipc/inputValidation')>(
      '../../ipc/inputValidation',
    ).validateSenderEnablePayload

    type Result = { success: boolean; error?: string }
    const update = async (payload: unknown): Promise<Result> => {
      setupSenderHandlers(mockIpcMain, mockControllerManager as any)
      return (await getHandler(LIGHT.UPDATE_ENTTEC_CONFIG)(null, payload)) as Result
    }

    beforeEach(() => {
      validateEnable.mockImplementation(realValidate)
    })

    it('restarts Enttec Pro with the validated config when the sender is running', async () => {
      isSenderEnabled.mockReturnValue(true)

      const r = await update({ devicePath: '/dev/ttyUSB0', dmxSpeed: 20 })

      expect(r).toEqual({ success: true })
      expect(restartSender).toHaveBeenCalledWith('enttecpro', {
        sender: 'enttecpro',
        devicePath: '/dev/ttyUSB0',
        universe: 0,
        dmxSpeed: 20,
      })
    })

    it('restarts a sender that is still starting, which the manager counts as enabled', async () => {
      // isSenderEnabled covers a sender still initializing, getEnabledSenders does not.
      isSenderEnabled.mockReturnValue(true)
      getEnabledSenders.mockReturnValue([])

      await update({ devicePath: '/dev/ttyUSB0', dmxSpeed: 20 })

      expect(restartSender).toHaveBeenCalledTimes(1)
    })

    it('does nothing, and reports success, when Enttec Pro is not running', async () => {
      isSenderEnabled.mockReturnValue(false)

      const r = await update({ devicePath: '/dev/ttyUSB0', dmxSpeed: 40 })

      expect(r).toEqual({ success: true })
      expect(restartSender).not.toHaveBeenCalled()
    })

    it('takes a config with no port yet while the sender is off', async () => {
      isSenderEnabled.mockReturnValue(false)

      const r = await update({ devicePath: '', dmxSpeed: 25 })

      expect(r).toEqual({ success: true })
      expect(restartSender).not.toHaveBeenCalled()
    })

    it.each([null, 'COM3', 42])('refuses a payload that is not an object (%p)', async (payload) => {
      isSenderEnabled.mockReturnValue(true)

      const r = await update(payload)

      expect(r.success).toBe(false)
      expect(restartSender).not.toHaveBeenCalled()
    })

    it.each([Number.NaN, Number.POSITIVE_INFINITY, '30'])(
      'refuses a non-finite or non-number rate for a running sender (%p)',
      async (dmxSpeed) => {
        isSenderEnabled.mockReturnValue(true)

        const r = await update({ devicePath: '/dev/ttyUSB0', dmxSpeed })

        expect(r).toEqual({ success: false, error: 'EnttecPro dmxSpeed must be a finite number' })
        expect(restartSender).not.toHaveBeenCalled()
      },
    )

    it('refuses a missing port for a running sender', async () => {
      isSenderEnabled.mockReturnValue(true)

      const r = await update({ dmxSpeed: 40 })

      expect(r.success).toBe(false)
      expect(restartSender).not.toHaveBeenCalled()
    })

    it('reports a failed restart and tells the renderer the sender did not start', async () => {
      isSenderEnabled.mockReturnValue(true)
      restartSender.mockRejectedValueOnce(new Error('port gone'))

      const r = await update({ devicePath: '/dev/ttyUSB0', dmxSpeed: 40 })

      expect(r.success).toBe(false)
      expect(r.error).toContain('port gone')
      expect(sendToAllWindows).toHaveBeenCalledWith(RENDERER_RECEIVE.SENDER_START_FAILED, {
        sender: 'enttecpro',
        error: r.error,
      })
    })
  })

  describe('the IPC preview stream', () => {
    let nextId = 1
    const page = () => Object.assign(new EventEmitter(), { id: nextId++ })
    const enable = (from: EventEmitter) =>
      getHandler(LIGHT.SENDER_ENABLE)({ sender: from }, { sender: 'ipc' })
    const disable = (from: EventEmitter) =>
      getHandler(LIGHT.SENDER_DISABLE)({ sender: from }, { sender: 'ipc' })

    beforeEach(() => {
      setupSenderHandlers(mockIpcMain, mockControllerManager as any)
      validateEnable.mockReturnValue({ ok: true, value: { sender: 'ipc' } })
    })

    it('stops when the only page showing it lets it go', async () => {
      const main = page()
      await enable(main)

      await disable(main)

      expect(disableSender).toHaveBeenCalledWith('ipc')
    })

    it('keeps running while another page shows it', async () => {
      const main = page()
      const popOut = page()
      await enable(main)
      await enable(popOut)

      await disable(main)
      expect(disableSender).not.toHaveBeenCalled()

      await disable(popOut)
      expect(disableSender).toHaveBeenCalledWith('ipc')
    })

    it('stops once the last page showing it closes', async () => {
      const main = page()
      const popOut = page()
      await enable(main)
      await enable(popOut)
      await disable(main)

      popOut.emit('destroyed')
      await Promise.resolve()

      expect(disableSender).toHaveBeenCalledWith('ipc')
    })

    it('stops once the last page showing it stops running', async () => {
      const main = page()
      await enable(main)

      main.emit('render-process-gone', {}, { reason: 'crashed' })
      await Promise.resolve()

      expect(disableSender).toHaveBeenCalledWith('ipc')
    })

    it('forgets a page that reloads', async () => {
      const main = page()
      const popOut = page()
      await enable(main)
      await enable(popOut)

      main.emit('did-navigate')
      await disable(popOut)

      expect(disableSender).toHaveBeenCalledWith('ipc')
    })
  })
})
