import { createLogger } from '../../shared/logger'
import { handleInvoke, handlePersistingInvoke } from './handleInvoke'
import { refusesSender } from './senderOrigin'
import { IpcMain, type WebContents } from 'electron'
import { ControllerManager } from '../controllers/ControllerManager'
import { LIGHT } from '../../shared/ipcChannels'
import { isPlainObject } from './inputValidation'
import {
  bindConsoleModeToRenderer,
  watchRendererPresence,
} from '../controllers/consoleRendererBinding'
import { parseFixtureConfigPatch } from '../../photonics-dmx/helpers/fixtureParsing'

const log = createLogger('console-handlers')

/**
 * DMX Console: exclusive manual buffer mode and moving-head configuration updates.
 */
export function setupConsoleHandlers(ipcMain: IpcMain, controllerManager: ControllerManager): void {
  // The page each console session is bound to, so re-enabling from the same page does not stack
  // another set of listeners on it. Cleared when that binding releases, so a page that reloads and
  // opens the console again is followed again.
  let boundSender: WebContents | null = null

  handleInvoke(ipcMain, LIGHT.CONSOLE_ENABLE, log, async (event, data: unknown) => {
    if (!isPlainObject(data) || typeof data.rigId !== 'string' || data.rigId.trim() === '') {
      return { success: false as const, error: 'Invalid console enable payload' }
    }
    const sender = event.sender
    const presence = watchRendererPresence(sender)
    const result = await controllerManager.enableConsoleMode(data.rigId).finally(presence.stop)
    if (result.success && presence.hasGone()) {
      // Nothing is left to release a console opened for a page that went while the entry waited.
      await controllerManager.disableConsoleMode()
      return { success: false as const, error: 'The page that opened the console has gone' }
    }
    if (result.success && boundSender !== sender) {
      boundSender = sender
      bindConsoleModeToRenderer(sender, () => {
        if (boundSender === sender) {
          boundSender = null
        }
        return controllerManager.disableConsoleMode()
      })
    }
    return result
  })

  handleInvoke(ipcMain, LIGHT.CONSOLE_DISABLE, log, async () => {
    return await controllerManager.disableConsoleMode()
  })

  handleInvoke(ipcMain, LIGHT.GET_CONSOLE_ACTIVE, log, () => {
    return controllerManager.getConsoleModeController().isConsoleActive()
  })

  ipcMain.on(LIGHT.CONSOLE_SEND_DMX, (event, data: unknown) => {
    if (refusesSender(event, LIGHT.CONSOLE_SEND_DMX, log)) {
      return
    }
    if (!isPlainObject(data) || typeof data.rigId !== 'string' || !isPlainObject(data.buffer)) {
      return
    }
    const buffer: Record<number, number> = {}
    for (const [k, v] of Object.entries(data.buffer)) {
      const ch = Number(k)
      if (Number.isFinite(ch) && typeof v === 'number' && Number.isFinite(v)) {
        buffer[ch] = v
      }
    }
    controllerManager.getConsoleModeController().sendConsoleDmx(data.rigId, buffer)
  })

  handlePersistingInvoke(
    ipcMain,
    LIGHT.CONSOLE_SET_FIXTURE_CONFIG,
    log,
    async (_, data: unknown) => {
      if (
        !isPlainObject(data) ||
        typeof data.rigId !== 'string' ||
        typeof data.lightId !== 'string' ||
        typeof data.fixtureId !== 'string' ||
        !isPlainObject(data.config)
      ) {
        return { success: false as const, error: 'Invalid console set fixture config payload' }
      }
      const faults: string[] = []
      const config = parseFixtureConfigPatch(data.config, 'payload', (message) =>
        faults.push(message),
      )
      if (faults.length > 0) {
        return { success: false as const, error: faults.join(', ') }
      }
      // setConsoleFixtureConfig restarts controllers internally, and restartControllers() fires the
      // CONTROLLERS_RESTARTED broadcast.
      const result = await controllerManager.getConsoleModeController().setConsoleFixtureConfig({
        rigId: data.rigId,
        lightId: data.lightId,
        fixtureId: data.fixtureId,
        config,
      })
      return result
    },
  )
}
