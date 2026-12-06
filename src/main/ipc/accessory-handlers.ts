import type { IpcMain, WebContents } from 'electron'
import type { ConfigurationManager } from '../../services/configuration/ConfigurationManager'
import { CONFIG, LIGHT, RENDERER_RECEIVE } from '../../shared/ipcChannels'
import type { IpcErrorResult, IpcSuccessResult } from '../../shared/ipcTypes'
import {
  withBlackoutKeyAccessoriesOff,
  type AccessoryKeyBinding,
  type DmxAccessory,
} from '../../photonics-dmx/types/accessories'
import { parseKeyBinding } from '../../photonics-dmx/helpers/accessoryParsing'
import type { AccessoryRuntime } from '../../photonics-dmx/controllers/AccessoryRuntime'
import { handleInvoke, handlePersistingInvoke } from './handleInvoke'
import { isNonEmptyString, isPlainObject, validateDmxAccessoriesPayload } from './inputValidation'
import { sendToAllWindows } from '../utils/windowUtils'
import { onRendererGone } from '../utils/rendererGone'
import { blackoutShortcutOf, type BlackoutShortcutBinding } from '../../shared/blackoutShortcut'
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

/**
 * Turns off each enabled accessory holding a key the blackout key now takes, saves the list, and
 * applies it and tells every window. DMX Setup and the blackout key settings say which and why.
 */
export async function turnOffBlackoutKeyAccessories(
  host: {
    getConfig(): Pick<ConfigurationManager, 'updateAccessories'>
    setAccessories(accessories: readonly DmxAccessory[]): void
  },
  blackout: BlackoutShortcutBinding,
): Promise<void> {
  let turnedOff: DmxAccessory[] = []
  const accessories = await host.getConfig().updateAccessories((current) => {
    const result = withBlackoutKeyAccessoriesOff(current, blackout)
    turnedOff = result.turnedOff
    return turnedOff.length === 0 ? current : result.accessories
  })
  if (turnedOff.length === 0) return
  log.warn(`Turned off on the blackout key: ${turnedOff.map(({ name }) => name).join(', ')}`)
  host.setAccessories(accessories)
  sendToAllWindows(RENDERER_RECEIVE.ACCESSORIES_CHANGED, accessories)
}

/** A Test button's press or release on the DMX Setup page of `page`. */
function testAccessory(
  host: Pick<AccessoryHandlerHost, 'getAccessoryRuntime'>,
  heldTests: HeldByPage<string>,
  page: WebContents,
  data: unknown,
): IpcSuccessResult | IpcErrorResult {
  if (!isPlainObject(data) || !isNonEmptyString(data.id)) {
    return { success: false, error: 'Test accessory payload must name an accessory' }
  }
  if (data.edge !== 'down' && data.edge !== 'up') {
    return { success: false, error: 'Test accessory payload must be a press or a release' }
  }
  const result = host.getAccessoryRuntime().test(data.id, data.edge)
  if (result.success) heldTests.follow(page, data.id, data.edge)
  return result
}

/** A key trigger's press or release from the key listener of `page`. */
function accessoryKeyEdge(
  host: Pick<AccessoryHandlerHost, 'getAccessoryRuntime'>,
  heldKeys: HeldByPage<HeldKey>,
  page: WebContents,
  data: unknown,
): IpcSuccessResult | IpcErrorResult {
  const binding = isPlainObject(data) ? parseKeyBinding(data.binding, 'binding') : null
  if (
    !isPlainObject(data) ||
    !isNonEmptyString(data.id) ||
    typeof data.trigger !== 'number' ||
    !Number.isInteger(data.trigger) ||
    !binding?.ok ||
    (data.edge !== 'down' && data.edge !== 'up')
  ) {
    return { success: false, error: 'Accessory key edge payload is malformed' }
  }
  const key = { id: data.id, trigger: data.trigger, binding: binding.value }
  host.getAccessoryRuntime().keyEdge(key.id, key.trigger, key.binding, data.edge)
  heldKeys.follow(page, key, data.edge)
  return { success: true }
}

type HeldKey = { id: string; trigger: number; binding: AccessoryKeyBinding }

/**
 * What each page holds down, a key or a Test button, each released when its page reloads, closes or
 * stops running.
 */
class HeldByPage<T> {
  private readonly pages = new Map<number, { keys: Map<string, T>; stop: () => void }>()

  constructor(
    private readonly nameOf: (key: T) => string,
    private readonly release: (key: T) => void,
  ) {}

  follow(page: WebContents, key: T, edge: 'down' | 'up'): void {
    const name = this.nameOf(key)
    const held = this.pages.get(page.id)
    if (edge === 'up') {
      held?.keys.delete(name)
      if (held?.keys.size === 0) this.forget(page.id)
      return
    }
    if (held) {
      held.keys.set(name, key)
      return
    }
    const keys = new Map([[name, key]])
    const stop = onRendererGone(page, () => {
      this.pages.delete(page.id)
      for (const down of keys.values()) this.release(down)
    })
    this.pages.set(page.id, { keys, stop })
  }

  private forget(pageId: number): void {
    this.pages.get(pageId)?.stop()
    this.pages.delete(pageId)
  }
}

export function setupAccessoryHandlers(
  ipcMain: Pick<IpcMain, 'handle'>,
  host: AccessoryHandlerHost,
): void {
  handleInvoke(ipcMain, CONFIG.GET_ACCESSORIES, log, () => host.getConfig().getAccessories())
  handlePersistingInvoke(ipcMain, CONFIG.SAVE_ACCESSORIES, log, (_, data: unknown) =>
    saveAccessoryList(host, data),
  )
  handleInvoke(ipcMain, LIGHT.GET_ACCESSORY_STATES, log, () =>
    host.getAccessoryRuntime().getStates(),
  )
  const heldTests = new HeldByPage<string>(
    (id) => id,
    (id) => host.getAccessoryRuntime().test(id, 'up'),
  )
  handleInvoke(ipcMain, LIGHT.TEST_ACCESSORY, log, (event, data: unknown) =>
    testAccessory(host, heldTests, event.sender, data),
  )
  const heldKeys = new HeldByPage<HeldKey>(
    ({ id, trigger }) => `${id}#${trigger}`,
    ({ id, trigger, binding }) => host.getAccessoryRuntime().keyEdge(id, trigger, binding, 'up'),
  )
  handleInvoke(ipcMain, LIGHT.ACCESSORY_KEY_EDGE, log, (event, data: unknown) =>
    accessoryKeyEdge(host, heldKeys, event.sender, data),
  )
}
