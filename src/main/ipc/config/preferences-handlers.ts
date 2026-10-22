import { app, IpcMain } from 'electron'
import { ControllerManager } from '../../controllers/ControllerManager'
import { applyAfterSave, ipcError } from '../ipcResult'
import { CONFIG } from '../../../shared/ipcChannels'
import type { BlackoutShortcutBinding } from '../../../shared/blackoutShortcut'
import { validatePreferencesSave } from '../inputValidation'
import { createLogger } from '../../../shared/logger'
import { handleInvoke, handlePersistingInvoke } from '../handleInvoke'
import { applySavedPreferences } from './preferenceLiveApply'
const log = createLogger('preferences-handlers')

/**
 * @param onBlackoutShortcutChanged Rebinds the application's system-wide blackout shortcut after a
 *   save changes its key or scope.
 */
export function registerPreferencesDiagnosticsConfigHandlers(
  ipcMain: IpcMain,
  controllerManager: ControllerManager,
  onBlackoutShortcutChanged: (binding: BlackoutShortcutBinding) => void,
): void {
  handleInvoke(ipcMain, CONFIG.GET_APP_VERSION, log, () => {
    return app.getVersion()
  })

  handleInvoke(ipcMain, CONFIG.GET_VALIDATION_ERRORS, log, () => {
    return controllerManager.flushValidationErrors()
  })

  handleInvoke(ipcMain, CONFIG.GET_CORRUPT_RECOVERY_EVENTS, log, () => {
    return { files: controllerManager.getConfig().drainConfigCorruptRecovery() }
  })

  handleInvoke(ipcMain, CONFIG.GET_PREFS, log, async () => {
    return controllerManager.getConfig().getAllPreferences()
  })

  handlePersistingInvoke(ipcMain, CONFIG.SAVE_PREFS, log, async (_, updates: unknown) => {
    try {
      const config = controllerManager.getConfig()
      const validation = validatePreferencesSave(updates, () => config.getAudioGameModeConfig())
      if (!validation.ok) {
        return { success: false, error: validation.error }
      }
      const masterAtSaveStart = controllerManager.getMasterOutput().getSnapshot()
      await config.updatePreferences(validation.value)
      return await applyAfterSave(log, 'preferences', () =>
        applySavedPreferences(validation.value, {
          controllerManager,
          onBlackoutShortcutChanged,
          masterAtSaveStart,
        }),
      )
    } catch (error) {
      log.error('Error saving preferences:', error)
      return ipcError(error)
    }
  })
}
