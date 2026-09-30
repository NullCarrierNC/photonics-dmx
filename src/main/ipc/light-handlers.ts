import { IpcMain } from 'electron'
import { ControllerManager } from '../controllers/ControllerManager'
import { CueRegistry, CueStateUpdate } from '../../photonics-dmx/cues/registries/CueRegistry'
import { sendToAllWindows } from '../utils/windowUtils'
import { setupSenderHandlers } from './sender-handlers'
import { setupSimulationHandlers } from './simulation-handlers'
import { setupCueGroupHandlers } from './cue-group-handlers'
import { setupCueSelectionPrefsHandlers } from './cue-selection-prefs-handlers'
import { setupMotionGroupHandlers } from './motion-group-handlers'
import { setupMotionRuntimeHandlers } from './motion-runtime-handlers'
import { RENDERER_RECEIVE } from '../../shared/ipcChannels'
import { createCueStateFilter } from './cueStateUpdates'

/**
 * Set up light-related IPC handlers.
 * Composes sender, simulation, cue-group registry, cue selection preference, and motion-group handlers,
 * and registers the cue state update callback.
 */
export function setupLightHandlers(ipcMain: IpcMain, controllerManager: ControllerManager): void {
  const shouldSend = createCueStateFilter()
  const sendCueStateUpdate = (cueState: CueStateUpdate) => {
    if (!shouldSend(cueState)) return
    const registry = CueRegistry.getInstance()
    const group = registry.getGroup(cueState.groupId)
    const groupName = group ? group.name : null
    sendToAllWindows(RENDERER_RECEIVE.CUE_STATE_UPDATE, {
      cueType: cueState.cueType,
      groupId: cueState.groupId,
      groupName,
      isFallback: cueState.isFallback,
      cueStyle: cueState.cueStyle,
      counter: cueState.counter,
      limit: cueState.limit,
    })
  }

  const registry = CueRegistry.getInstance()
  registry.setCueStateUpdateCallback(sendCueStateUpdate)

  setupSenderHandlers(ipcMain, controllerManager)
  setupSimulationHandlers(ipcMain, controllerManager)
  setupCueGroupHandlers(ipcMain, controllerManager)
  setupCueSelectionPrefsHandlers(ipcMain, controllerManager)
  setupMotionGroupHandlers(ipcMain, controllerManager)
  setupMotionRuntimeHandlers(ipcMain, controllerManager)
}
