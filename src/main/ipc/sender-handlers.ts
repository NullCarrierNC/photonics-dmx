import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import type { ControllerManager } from '../controllers/ControllerManager'
import { sendToAllWindows } from '../utils/windowUtils'
import { ipcError, ipcSuccess } from './ipcResult'
import { LIGHT, RENDERER_RECEIVE } from '../../shared/ipcChannels'
import { isPlainObject, validateSenderEnablePayload, validateSenderId } from './inputValidation'
import { createLogger } from '../../shared/logger'
import { handleInvoke, handlePersistingInvoke } from './handleInvoke'
import { networkInterfaces } from 'os'
import {
  listSacnInterfaceChoices,
  sacnSendingAddress,
} from '../../photonics-dmx/senders/sacnInterfaces'
import { PreviewStreamViewers } from './previewStreamViewers'

const log = createLogger('Ipc.Sender')

/**
 * A sender id recoverable from a payload the validator rejected, so the renderer can be told which
 * toggle to put back. Absent when the payload does not name a known sender.
 */
function senderIdFrom(data: unknown): string | null {
  if (data === null || typeof data !== 'object' || !('sender' in data)) {
    return null
  }
  const validated = validateSenderId((data as { sender: unknown }).sender)
  return validated.ok ? validated.value : null
}

/**
 * The sACN picker's label for a stored interface, with the address sACN sends from when that
 * differs from it, or marked not connected when no interface on this machine has it.
 */
function storedInterfaceLabel(
  stored: string,
  adapters: ReturnType<typeof networkInterfaces>,
): string {
  const address = sacnSendingAddress(stored, adapters)
  if (address === undefined) return `${stored} (not connected)`
  return address === stored ? stored : `${stored} (${address})`
}

/**
 * Set up sender-related IPC handlers (enable/disable, sACN config, network interfaces).
 */
export function setupSenderHandlers(
  ipcMain: Pick<IpcMain, 'handle'>,
  controllerManager: Pick<ControllerManager, 'runSenderOp'>,
): void {
  const previewViewers = new PreviewStreamViewers(() => {
    controllerManager
      .runSenderOp((senderManager) => senderManager.disableSender('ipc'))
      .catch((error: unknown) => log.error('Failed to stop the IPC preview stream:', error))
  })
  /** The page behind an invoke, absent for a call that did not come from one. */
  const pageOf = (event: IpcMainInvokeEvent | null) => event?.sender ?? null

  handleInvoke(ipcMain, LIGHT.SENDER_ENABLE, log, async (event, data: unknown) => {
    const payloadValidation = validateSenderEnablePayload(data)
    if (!payloadValidation.ok) {
      sendToAllWindows(RENDERER_RECEIVE.SENDER_ERROR, payloadValidation.error)
      const rejected = senderIdFrom(data)
      if (rejected) {
        sendToAllWindows(RENDERER_RECEIVE.SENDER_START_FAILED, {
          sender: rejected,
          error: payloadValidation.error,
        })
      }
      return { success: false as const, error: payloadValidation.error }
    }
    const config = payloadValidation.value
    const sender = config.sender
    const page = pageOf(event)
    if (sender === 'ipc' && page) {
      previewViewers.add(page)
    }
    try {
      await controllerManager.runSenderOp(async (senderManager) => {
        if (!senderManager.isSenderEnabled(sender)) {
          await senderManager.enableSender(sender, sender, config)
        }
      })
      return ipcSuccess()
    } catch (error) {
      const err = ipcError(error)
      sendToAllWindows(RENDERER_RECEIVE.SENDER_START_FAILED, {
        sender,
        error: err.error,
      })
      return err
    }
  })

  handleInvoke(ipcMain, LIGHT.SENDER_DISABLE, log, async (event, data: unknown) => {
    if (data === null || typeof data !== 'object' || !('sender' in data)) {
      const msg = 'Invalid sender disable payload'
      sendToAllWindows(RENDERER_RECEIVE.SENDER_ERROR, msg)
      return { success: false as const, error: msg }
    }
    const senderValidation = validateSenderId((data as { sender: unknown }).sender)
    if (!senderValidation.ok) {
      sendToAllWindows(RENDERER_RECEIVE.SENDER_ERROR, senderValidation.error)
      return { success: false, error: senderValidation.error }
    }
    // The preview stream stays on while another page still shows it.
    const page = pageOf(event)
    if (senderValidation.value === 'ipc' && page && !previewViewers.remove(page)) {
      return ipcSuccess()
    }
    await controllerManager.runSenderOp((senderManager) =>
      senderManager.disableSender(senderValidation.value),
    )
    return ipcSuccess()
  })

  handlePersistingInvoke(ipcMain, LIGHT.UPDATE_SACN_CONFIG, log, async (_, config: unknown) => {
    try {
      if (!isPlainObject(config)) {
        return { success: false, error: 'Invalid sACN config payload' }
      }
      const payloadValidation = validateSenderEnablePayload({ sender: 'sacn', ...config })
      if (!payloadValidation.ok) {
        return { success: false as const, error: payloadValidation.error }
      }
      const sacnConfig = payloadValidation.value
      if (sacnConfig.sender !== 'sacn') {
        return { success: false as const, error: 'Internal validation mismatch' }
      }
      await controllerManager.runSenderOp(async (senderManager) => {
        if (senderManager.getEnabledSenders().includes('sacn')) {
          await senderManager.restartSender('sacn', sacnConfig)
          log.info('sACN configuration updated and sender restarted')
        } else {
          log.info('sACN not currently enabled, nothing to restart')
        }
      })
      return { success: true }
    } catch (error) {
      log.error('Error updating sACN configuration:', error)
      // A restart disables the running sender before it builds the new one, so a configuration the
      // driver refuses leaves sACN off. The renderer needs that to reach its toggle.
      const failed = ipcError(error)
      sendToAllWindows(RENDERER_RECEIVE.SENDER_START_FAILED, {
        sender: 'sacn',
        error: failed.error,
      })
      return failed
    }
  })

  handlePersistingInvoke(ipcMain, LIGHT.UPDATE_ARTNET_CONFIG, log, async (_, config: unknown) => {
    try {
      if (!isPlainObject(config)) {
        return { success: false, error: 'Invalid Art-Net config payload' }
      }
      const payloadValidation = validateSenderEnablePayload({ sender: 'artnet', ...config })
      if (!payloadValidation.ok) {
        return { success: false as const, error: payloadValidation.error }
      }
      const artnetConfig = payloadValidation.value
      if (artnetConfig.sender !== 'artnet') {
        return { success: false as const, error: 'Internal validation mismatch' }
      }
      await controllerManager.runSenderOp(async (senderManager) => {
        if (senderManager.getEnabledSenders().includes('artnet')) {
          await senderManager.restartSender('artnet', artnetConfig)
          log.info('Art-Net configuration updated and sender restarted')
        } else {
          log.info('Art-Net not currently enabled, nothing to restart')
        }
      })
      return { success: true }
    } catch (error) {
      log.error('Error updating Art-Net configuration:', error)
      const failed = ipcError(error)
      sendToAllWindows(RENDERER_RECEIVE.SENDER_START_FAILED, {
        sender: 'artnet',
        error: failed.error,
      })
      return failed
    }
  })

  handlePersistingInvoke(ipcMain, LIGHT.UPDATE_ENTTEC_CONFIG, log, async (_, config: unknown) => {
    try {
      if (!isPlainObject(config)) {
        return { success: false, error: 'Invalid Enttec Pro config payload' }
      }
      // The renderer sends every saved edit, running or not. With nothing running or starting
      // there is nothing to apply it to, and a half-filled config (no port yet) is not an error.
      return await controllerManager.runSenderOp(async (senderManager) => {
        if (!senderManager.isSenderEnabled('enttecpro')) {
          log.info('Enttec Pro not currently enabled, nothing to restart')
          return { success: true as const }
        }
        const payloadValidation = validateSenderEnablePayload({
          sender: 'enttecpro',
          devicePath: config.devicePath,
          dmxSpeed: config.dmxSpeed,
        })
        if (!payloadValidation.ok) {
          return { success: false as const, error: payloadValidation.error }
        }
        const enttecConfig = payloadValidation.value
        if (enttecConfig.sender !== 'enttecpro') {
          return { success: false as const, error: 'Internal validation mismatch' }
        }
        await senderManager.restartSender('enttecpro', enttecConfig)
        log.info('Enttec Pro configuration updated and sender restarted')
        return { success: true as const }
      })
    } catch (error) {
      log.error('Error updating Enttec Pro configuration:', error)
      const failed = ipcError(error)
      sendToAllWindows(RENDERER_RECEIVE.SENDER_START_FAILED, {
        sender: 'enttecpro',
        error: failed.error,
      })
      return failed
    }
  })

  handleInvoke(ipcMain, LIGHT.GET_NETWORK_INTERFACES, log, async (_event, stored) => {
    if (typeof stored !== 'string') {
      return { ...ipcError('The stored sACN interface must be a string'), interfaces: [] }
    }
    try {
      const adapters = networkInterfaces()
      const interfaces = listSacnInterfaceChoices(adapters).map(({ name, address }) => ({
        name: `${name}: ${address}`,
        value: address,
        family: 'IPv4',
      }))

      return {
        success: true,
        interfaces,
        storedLabel: storedInterfaceLabel(stored, adapters),
      }
    } catch (error) {
      log.error('Error getting network interfaces:', error)
      return {
        ...ipcError(error),
        interfaces: [],
      }
    }
  })
}
