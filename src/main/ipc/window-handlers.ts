import { IpcMain } from 'electron'
import { WindowManager } from '../WindowManager'
import { ipcError } from './ipcResult'
import { RENDERER_SEND, WINDOW } from '../../shared/ipcChannels'
import { createLogger } from '../../shared/logger'
import { handleInvoke } from './handleInvoke'
import { refusesSender } from './senderOrigin'
const log = createLogger('window-handlers')

/**
 * Set up window-related IPC handlers
 */
export function setupWindowHandlers(ipcMain: IpcMain, windowManager: WindowManager): void {
  handleInvoke(ipcMain, WINDOW.OPEN_CUE_EDITOR, log, () => {
    try {
      windowManager.openCueEditorWindow()
      return { success: true }
    } catch (error) {
      log.error('Failed to open cue editor window:', error)
      return {
        ...ipcError(error),
      }
    }
  })

  handleInvoke(ipcMain, WINDOW.OPEN_AUDIO_PREVIEW, log, () => {
    try {
      windowManager.openAudioPreviewWindow()
      return { success: true }
    } catch (error) {
      log.error('Failed to open audio preview window:', error)
      return {
        ...ipcError(error),
      }
    }
  })

  handleInvoke(ipcMain, WINDOW.CLOSE_AUDIO_PREVIEW, log, () => {
    windowManager.closeAudioPreviewWindow()
    return { success: true }
  })

  handleInvoke(ipcMain, WINDOW.OPEN_DMX_PREVIEW, log, () => {
    try {
      windowManager.openDmxPreviewWindow()
      return { success: true }
    } catch (error) {
      log.error('Failed to open DMX preview window:', error)
      return ipcError(error)
    }
  })

  handleInvoke(ipcMain, WINDOW.CLOSE_DMX_PREVIEW, log, () => {
    windowManager.closeDmxPreviewWindow()
    return { success: true }
  })

  handleInvoke(ipcMain, WINDOW.GET_POP_OUTS, log, () => windowManager.popOutWindows())

  // Pages report their unsaved changes, so a Quit can ask about each before any window closes.
  ipcMain.on(RENDERER_SEND.UNSAVED_CHANGES, (event, unsaved: unknown) => {
    if (refusesSender(event, RENDERER_SEND.UNSAVED_CHANGES, log)) {
      return
    }
    if (typeof unsaved === 'boolean') {
      windowManager.setUnsavedChanges(event.sender, unsaved)
    }
  })
}
