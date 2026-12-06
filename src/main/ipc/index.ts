import { IpcMain } from 'electron'
import { ControllerManager } from '../controllers/ControllerManager'
import { WindowManager } from '../WindowManager'
import { setupConfigHandlers } from './config-handlers'
import type { BlackoutShortcutBinding } from '../../shared/blackoutShortcut'
import { setupLightHandlers } from './light-handlers'
import { setupCueHandlers } from './cue-handlers'
import { setupNodeCueHandlers } from './node-cue-handlers'
import { setupEffectHandlers } from './effect-handlers'
import { setupShellHandlers } from './shell-handlers'
import { setupWindowHandlers } from './window-handlers'
import { setupConsoleHandlers } from './console-handlers'
import { setupMasterOutputHandlers } from './master-output-handlers'
import { setupAccessoryHandlers } from './accessory-handlers'
import { setupLifecycleHandlers } from './lifecycle-handlers'
import { setupNoticeHandlers, type NoticeChannelTarget } from './notice-handlers'
import { setupLogHandlers } from './log-handlers'

/**
 * Set up all IPC handlers
 * @param ipcMain The Electron IPC main instance
 * @param controllerManager The controller manager instance
 * @param windowManager The window manager instance
 *
 * Note: setupLightHandlers composes sender, simulation, cue-group registry, cue selection prefs,
 * and motion-group handlers internally.
 */
export function setupIpcHandlers(
  ipcMain: IpcMain,
  controllerManager: ControllerManager,
  windowManager: WindowManager,
  onBlackoutShortcutChanged: (binding: BlackoutShortcutBinding) => void,
  notices: NoticeChannelTarget,
): void {
  setupConfigHandlers(ipcMain, controllerManager, onBlackoutShortcutChanged)
  setupLightHandlers(ipcMain, controllerManager)
  setupConsoleHandlers(ipcMain, controllerManager)
  setupMasterOutputHandlers(ipcMain, controllerManager)
  setupAccessoryHandlers(ipcMain, controllerManager)
  setupCueHandlers(ipcMain, controllerManager)
  setupNodeCueHandlers(ipcMain, controllerManager)
  setupEffectHandlers(ipcMain, controllerManager)
  setupShellHandlers(ipcMain)
  setupWindowHandlers(ipcMain, windowManager)
  setupLifecycleHandlers(ipcMain, controllerManager)
  setupNoticeHandlers(ipcMain, notices)
  setupLogHandlers(ipcMain, windowManager)

  const audio = controllerManager.getListenerLifecycle().audio
  audio.setBroadcastAudioMirror((data) => {
    windowManager.broadcastAudioMirror(data)
  })
  audio.setOpenCaptureWindow(() => windowManager.ensureMainWindow())
  audio.setCaptureContentsId(() => windowManager.mainWindowContentsId())
}
