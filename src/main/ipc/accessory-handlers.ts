import type { IpcMain } from 'electron'
import type { ConfigurationManager } from '../../services/configuration/ConfigurationManager'
import { CONFIG, RENDERER_RECEIVE } from '../../shared/ipcChannels'
import type { IpcErrorResult, IpcSuccessResult } from '../../shared/ipcTypes'
import { handleInvoke } from './handleInvoke'
import { validateDmxAccessoriesPayload } from './inputValidation'
import { sendToAllWindows } from '../utils/windowUtils'
import { createLogger } from '../../shared/logger'

const log = createLogger('accessory-handlers')

/** What the accessory handlers read on the controller manager. */
export interface AccessoryHandlerHost {
  getConfig(): Pick<ConfigurationManager, 'getAccessories' | 'saveAccessories'>
}

/** Saves a list from the renderer and tells every window. Applies without a controller restart. */
export async function saveAccessoryList(
  host: AccessoryHandlerHost,
  data: unknown,
): Promise<IpcSuccessResult | IpcErrorResult> {
  const validation = validateDmxAccessoriesPayload(data)
  if (!validation.ok) {
    return { success: false, error: validation.error }
  }
  await host.getConfig().saveAccessories(validation.value)
  sendToAllWindows(RENDERER_RECEIVE.ACCESSORIES_CHANGED, validation.value)
  return { success: true }
}

export function setupAccessoryHandlers(
  ipcMain: Pick<IpcMain, 'handle'>,
  host: AccessoryHandlerHost,
): void {
  handleInvoke(ipcMain, CONFIG.GET_ACCESSORIES, log, () => host.getConfig().getAccessories())
  handleInvoke(ipcMain, CONFIG.SAVE_ACCESSORIES, log, (_, data: unknown) =>
    saveAccessoryList(host, data),
  )
}
