import { handleInvoke } from './handleInvoke'
import { ipcError } from './ipcResult'
import { refusesSender } from './senderOrigin'
import { IpcMain } from 'electron'
import { ControllerManager } from '../controllers/ControllerManager'
import { CueData } from '../../photonics-dmx/cues/types/cueTypes'
import { sendToAllWindows } from '../utils/windowUtils'
import { CUE, RENDERER_RECEIVE } from '../../shared/ipcChannels'
import { createLogger } from '../../shared/logger'
const log = createLogger('cue-handlers')

/**
 * Set up cue-related IPC handlers
 * @param ipcMain The Electron IPC main instance
 * @param controllerManager The controller manager instance
 */
export function setupCueHandlers(ipcMain: IpcMain, controllerManager: ControllerManager): void {
  // The YARG and RB3 switches. Each answers once the queued change is done, and a refused or failed
  // change answers as a failure, so the switch can go back. A listener that fails to start reports
  // on its error channel itself. A start the lifecycle refuses never reaches the listener, so the
  // refusal is reported on that channel here.
  const startSwitches = [
    [CUE.YARG_LISTENER_ENABLED, RENDERER_RECEIVE.YARG_ERROR, () => controllerManager.enableYarg()],
    [CUE.RB3E_LISTENER_ENABLED, RENDERER_RECEIVE.RB3_ERROR, () => controllerManager.enableRb3()],
  ] as const
  for (const [channel, errorChannel, start] of startSwitches) {
    handleInvoke(ipcMain, channel, log, async () => {
      try {
        return await start()
      } catch (error) {
        const refusal = ipcError(error)
        sendToAllWindows(errorChannel, {
          type: 'start-refused',
          message: refusal.error,
          autoDisabled: true,
        })
        return refusal
      }
    })
  }
  const stopSwitches = [
    [CUE.YARG_LISTENER_DISABLED, () => controllerManager.disableYarg()],
    [CUE.RB3E_LISTENER_DISABLED, () => controllerManager.disableRb3()],
  ] as const
  for (const [channel, change] of stopSwitches) {
    handleInvoke(ipcMain, channel, log, async () => {
      await change()
      return { success: true }
    })
  }

  // Disable YARG
  handleInvoke(ipcMain, CUE.DISABLE_YARG, log, async () => {
    await controllerManager.disableYarg()
    return { success: true }
  })

  // Disable RB3
  handleInvoke(ipcMain, CUE.DISABLE_RB3, log, async () => {
    await controllerManager.disableRb3()
    return { success: true }
  })

  // Get RB3 current mode
  handleInvoke(ipcMain, CUE.RB3E_GET_MODE, log, () => {
    return controllerManager.getListenerLifecycle().yargRb3.getRb3Mode()
  })

  // Get RB3 processor statistics
  handleInvoke(ipcMain, CUE.RB3E_GET_STATS, log, () => {
    return controllerManager.getListenerLifecycle().yargRb3.getRb3ProcessorStats()
  })

  handleInvoke(ipcMain, CUE.GET_PACKET_FORMAT_WARNINGS, log, () =>
    controllerManager.getListenerLifecycle().yargRb3.getPacketFormatWarnings(),
  )

  // Send handled cue data to renderer
  const sendCueHandledData = (cueData: CueData) => {
    sendToAllWindows(RENDERER_RECEIVE.CUE_HANDLED, cueData)
  }

  // Windows following the cue-data mirror. It runs while any of them follows it, and it follows
  // the listener coordinator, so it carries on through a listener switch and a controller restart.
  const mirroring = new Set<number>()
  const watched = new Set<number>()
  let stopMirror: (() => void) | null = null
  const syncMirror = (): void => {
    if (mirroring.size > 0 && !stopMirror) {
      stopMirror = controllerManager.getListenerLifecycle().yargRb3.onCueHandled(sendCueHandledData)
    } else if (mirroring.size === 0 && stopMirror) {
      stopMirror()
      stopMirror = null
    }
  }

  ipcMain.on(CUE.SET_LISTEN_CUE_DATA, (event, shouldListen: unknown) => {
    if (refusesSender(event, CUE.SET_LISTEN_CUE_DATA, log)) {
      return
    }
    const windowId = event.sender.id
    if (shouldListen === true) {
      mirroring.add(windowId)
    } else {
      mirroring.delete(windowId)
    }
    if (!watched.has(windowId)) {
      watched.add(windowId)
      event.sender.once('destroyed', () => {
        watched.delete(windowId)
        mirroring.delete(windowId)
        syncMirror()
      })
    }
    syncMirror()
  })

  // Set cue style
  ipcMain.on(CUE.CUE_STYLE, (event, style: unknown) => {
    if (refusesSender(event, CUE.CUE_STYLE, log)) {
      return
    }
    if (style !== 'simple' && style !== 'complex') {
      log.warn(`Ignoring invalid cue style payload: ${String(style)}`)
      return
    }
    controllerManager
      .getConfig()
      .setPreference('complex', style === 'complex')
      .catch((err) => log.error('Failed to save cue style preference:', err))
  })
}
