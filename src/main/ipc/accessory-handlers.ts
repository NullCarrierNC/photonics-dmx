import type { IpcMain } from 'electron'
import type { ConfigurationManager } from '../../services/configuration/ConfigurationManager'
import { CONFIG, LIGHT, RENDERER_RECEIVE } from '../../shared/ipcChannels'
import type { IpcErrorResult, IpcSuccessResult } from '../../shared/ipcTypes'
import type { DmxAccessory } from '../../photonics-dmx/types/accessories'
import type { AccessoryRuntime } from '../../photonics-dmx/controllers/AccessoryRuntime'
import { handleInvoke } from './handleInvoke'
import { isNonEmptyString, isPlainObject, validateDmxAccessoriesPayload } from './inputValidation'
import { sendToAllWindows } from '../utils/windowUtils'
import { blackoutShortcutOf } from '../../shared/blackoutShortcut'
import { createLogger } from '../../shared/logger'

const log = createLogger('accessory-handlers')

/** What the accessory handlers read on the controller manager. */
export interface AccessoryHandlerHost {
  getConfig(): Pick<
    ConfigurationManager,
    'getAccessories' | 'saveAccessories' | 'getAllPreferences'
  >
  setAccessories(accessories: readonly DmxAccessory[]): void
  getAccessoryRuntime(): Pick<AccessoryRuntime, 'getStates' | 'test' | 'keyEdge'>
}

/** Saves a list from the renderer and tells every window. Applies without a controller restart. */
export async function saveAccessoryList(
  host: AccessoryHandlerHost,
  data: unknown,
): Promise<IpcSuccessResult | IpcErrorResult> {
  const blackout = blackoutShortcutOf(host.getConfig().getAllPreferences())
  const validation = validateDmxAccessoriesPayload(data, blackout)
  if (!validation.ok) {
    return { success: false, error: validation.error }
  }
  await host.getConfig().saveAccessories(validation.value)
  host.setAccessories(validation.value)
  sendToAllWindows(RENDERER_RECEIVE.ACCESSORIES_CHANGED, validation.value)
  return { success: true }
}

/** Fires one accessory from the DMX Setup page. */
export function testAccessory(
  host: Pick<AccessoryHandlerHost, 'getAccessoryRuntime'>,
  data: unknown,
): IpcSuccessResult | IpcErrorResult {
  if (!isPlainObject(data) || !isNonEmptyString(data.id)) {
    return { success: false, error: 'Test accessory payload must name an accessory' }
  }
  return host.getAccessoryRuntime().test(data.id)
}

/** A key trigger's press or release from a renderer's key listener. */
export function accessoryKeyEdge(
  host: Pick<AccessoryHandlerHost, 'getAccessoryRuntime'>,
  data: unknown,
): IpcSuccessResult | IpcErrorResult {
  if (
    !isPlainObject(data) ||
    !isNonEmptyString(data.id) ||
    typeof data.trigger !== 'number' ||
    !Number.isInteger(data.trigger) ||
    (data.edge !== 'down' && data.edge !== 'up')
  ) {
    return { success: false, error: 'Accessory key edge payload is malformed' }
  }
  host.getAccessoryRuntime().keyEdge(data.id, data.trigger, data.edge)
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
  handleInvoke(ipcMain, LIGHT.GET_ACCESSORY_STATES, log, () =>
    host.getAccessoryRuntime().getStates(),
  )
  handleInvoke(ipcMain, LIGHT.TEST_ACCESSORY, log, (_, data: unknown) => testAccessory(host, data))
  handleInvoke(ipcMain, LIGHT.ACCESSORY_KEY_EDGE, log, (_, data: unknown) =>
    accessoryKeyEdge(host, data),
  )
}
