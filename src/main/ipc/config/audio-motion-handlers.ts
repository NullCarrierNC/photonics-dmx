import { handleInvoke, handlePersistingInvoke } from '../handleInvoke'
import { IpcMain } from 'electron'
import { ControllerManager } from '../../controllers/ControllerManager'
import { sendToAllWindows } from '../../utils/windowUtils'
import { CueRegistry } from '../../../photonics-dmx/cues/registries/CueRegistry'
import { applyAfterSave, ipcError, restartAfterSave } from '../ipcResult'
import { CONFIG, RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import {
  validateAudioCueType,
  validateAudioConfigPayload,
  validateAudioGameModePayload,
  validateCueRefPayload,
  validateNumberInRange,
  validateStageKitPriority,
} from '../inputValidation'
import { createLogger } from '../../../shared/logger'
import { CLOCK_RATE_MS_MAX, CLOCK_RATE_MS_MIN } from '../../../shared/clockRate'

const log = createLogger('audio-motion-handlers')

/** Shorthand for the audio listener surface every handler below drives. */
function audioOf(
  manager: ControllerManager,
): ReturnType<ControllerManager['getListenerLifecycle']>['audio'] {
  return manager.getListenerLifecycle().audio
}

export function registerAudioMotionConfigHandlers(
  ipcMain: IpcMain,
  controllerManager: ControllerManager,
): void {
  handleInvoke(ipcMain, CONFIG.GET_AUDIO_REACTIVE_CUES, log, async () => {
    try {
      const cues = audioOf(controllerManager).getAudioCueOptions()
      const activeCueType = audioOf(controllerManager).getActiveAudioCueType()
      const secondaryCueType = audioOf(controllerManager).getActiveSecondaryCueType()
      return {
        success: true,
        activeCueType,
        secondaryCueType,
        cues,
      }
    } catch (error) {
      log.error('Error getting audio reactive cue state:', error)
      return {
        ...ipcError(error),
        activeCueType: null,
        secondaryCueType: null,
        cues: [],
      }
    }
  })

  handleInvoke(ipcMain, CONFIG.SET_ACTIVE_AUDIO_CUE, log, async (_, cueType: unknown) => {
    // Structural validation rejects unknown cue types up front; the controller still re-checks
    // membership against currently-enabled groups (cue may be registered but disabled).
    const validation = validateAudioCueType(cueType)
    if (!validation.ok) {
      return { success: false, error: validation.error }
    }
    const result = audioOf(controllerManager).setActiveAudioCueType(validation.value)
    if (!result.success) {
      return result
    }
    return { success: true }
  })

  handleInvoke(ipcMain, CONFIG.GET_AUDIO_GAME_MODE, log, async () => {
    return audioOf(controllerManager).getAudioGameModeConfig()
  })

  handlePersistingInvoke(ipcMain, CONFIG.SET_AUDIO_GAME_MODE, log, async (_, updates: unknown) => {
    try {
      const base = audioOf(controllerManager).getAudioGameModeConfig()
      const validation = validateAudioGameModePayload(updates, base)
      if (!validation.ok) {
        return { success: false, error: validation.error }
      }
      await audioOf(controllerManager).setAudioGameModeConfig(validation.value)
      sendToAllWindows(RENDERER_RECEIVE.AUDIO_GAME_MODE_UPDATE, validation.value)
      return { success: true, config: validation.value }
    } catch (error) {
      log.error('Error setting audio game mode:', error)
      return { ...ipcError(error), success: false }
    }
  })

  handleInvoke(ipcMain, CONFIG.GET_MOTION_ENABLED, log, async () => {
    return controllerManager.getConfig().getPreference('motionEnabled') ?? true
  })

  handleInvoke(ipcMain, CONFIG.SET_MOTION_ENABLED, log, async (_, enabled: unknown) => {
    try {
      if (typeof enabled !== 'boolean') {
        return { success: false, error: 'motion enabled must be a boolean' }
      }
      await controllerManager.getConfig().setPreference('motionEnabled', enabled)
      return await applyAfterSave(log, 'motion enabled', () => {
        controllerManager.setMotionEnabledGlobal(enabled)
        sendToAllWindows(RENDERER_RECEIVE.MOTION_ENABLED_CHANGED, enabled)
      })
    } catch (error) {
      log.error('Error setting motion enabled:', error)
      return { ...ipcError(error), success: false }
    }
  })

  handleInvoke(ipcMain, CONFIG.GET_ACTIVE_AUDIO_MOTION_CUE, log, async () => {
    return (
      controllerManager.getConfig().getPreference('cueDomains').audioMotion.activeCueRef ?? null
    )
  })

  handlePersistingInvoke(
    ipcMain,
    CONFIG.SET_ACTIVE_AUDIO_MOTION_CUE,
    log,
    async (_, ref: unknown) => {
      try {
        const validation = validateCueRefPayload(ref)
        if (!validation.ok) {
          return { success: false, error: validation.error }
        }
        await controllerManager
          .getConfig()
          .updateCueDomain('audioMotion', { activeCueRef: validation.value })
        return await applyAfterSave(log, 'the active audio motion cue', () =>
          audioOf(controllerManager).setActiveAudioMotionCueRef(validation.value),
        )
      } catch (error) {
        log.error('Error setting active audio motion cue:', error)
        return { ...ipcError(error), success: false }
      }
    },
  )

  handleInvoke(ipcMain, CONFIG.GET_ACTIVE_YARG_MOTION_CUE, log, async () => {
    return controllerManager.getConfig().getPreference('cueDomains').yargMotion.activeCueRef ?? null
  })

  handlePersistingInvoke(
    ipcMain,
    CONFIG.SET_ACTIVE_YARG_MOTION_CUE,
    log,
    async (_, ref: unknown) => {
      try {
        const validation = validateCueRefPayload(ref)
        if (!validation.ok) {
          return { success: false, error: validation.error }
        }
        await controllerManager
          .getConfig()
          .updateCueDomain('yargMotion', { activeCueRef: validation.value })
        return await applyAfterSave(log, 'the active YARG motion cue', () =>
          controllerManager.setActiveYargMotionCueRef(validation.value),
        )
      } catch (error) {
        log.error('Error setting active YARG motion cue:', error)
        return { ...ipcError(error), success: false }
      }
    },
  )

  handleInvoke(ipcMain, CONFIG.GET_ACTIVE_RB3_MOTION_CUE, log, async () => {
    return controllerManager.getConfig().getPreference('cueDomains').rb3Motion.activeCueRef ?? null
  })

  handlePersistingInvoke(
    ipcMain,
    CONFIG.SET_ACTIVE_RB3_MOTION_CUE,
    log,
    async (_, ref: unknown) => {
      try {
        const validation = validateCueRefPayload(ref)
        if (!validation.ok) {
          return { success: false, error: validation.error }
        }
        await controllerManager
          .getConfig()
          .updateCueDomain('rb3Motion', { activeCueRef: validation.value })
        return await applyAfterSave(log, 'the active RB3 motion cue', () =>
          controllerManager.setActiveRb3MotionCueRef(validation.value),
        )
      } catch (error) {
        log.error('Error setting active RB3 motion cue:', error)
        return { ...ipcError(error), success: false }
      }
    },
  )

  handleInvoke(ipcMain, CONFIG.GET_STAGE_KIT_PRIORITY, log, async () => {
    const prefs = controllerManager.getConfig().getAllPreferences()
    return prefs.stageKitPrefs?.yargPriority || 'random'
  })

  handleInvoke(ipcMain, CONFIG.SET_STAGE_KIT_PRIORITY, log, async (_, priority: unknown) => {
    const validation = validateStageKitPriority(priority)
    if (!validation.ok) {
      return { success: false, error: validation.error }
    }
    await controllerManager.getConfig().updatePreferences({
      stageKitPrefs: { yargPriority: validation.value },
    })

    log.info('Updated stage kit priority to:', validation.value)
    return applyAfterSave(log, 'the Stage Kit priority', () => {
      const registry = CueRegistry.getInstance()
      registry.setStageKitPriority(validation.value)
      registry.clearConsistencyTracking()
    })
  })

  handleInvoke(ipcMain, CONFIG.GET_CLOCK_RATE, log, async () => {
    const clockRate = controllerManager.getConfig().getPreference('clockRate')
    return { success: true, clockRate }
  })

  handleInvoke(ipcMain, CONFIG.SET_CLOCK_RATE, log, async (_, clockRate: unknown) => {
    const rateValidation = validateNumberInRange(
      clockRate,
      CLOCK_RATE_MS_MIN,
      CLOCK_RATE_MS_MAX,
      'clockRate',
    )
    if (!rateValidation.ok) {
      return { success: false, error: rateValidation.error }
    }

    await controllerManager.getConfig().setClockRate(rateValidation.value)
    log.info('Updated clock rate to:', rateValidation.value, 'ms')
    return restartAfterSave(() => controllerManager.restartControllers())
  })

  handleInvoke(ipcMain, CONFIG.GET_AUDIO_CONFIG, log, async () => {
    return controllerManager.getConfig().getAudioConfig()
  })

  handlePersistingInvoke(ipcMain, CONFIG.SAVE_AUDIO_CONFIG, log, async (_, updates: unknown) => {
    const validation = validateAudioConfigPayload(updates)
    if (!validation.ok) {
      return { success: false, error: validation.error }
    }
    const validatedUpdates = validation.value

    const currentConfig = controllerManager.getConfig().getAudioConfig()
    const currentDeviceId = currentConfig?.deviceId
    const hasDeviceIdUpdate = 'deviceId' in validatedUpdates
    const newDeviceId = validatedUpdates.deviceId

    const deviceChanged =
      hasDeviceIdUpdate && (newDeviceId ?? undefined) !== (currentDeviceId ?? undefined)

    await controllerManager.getConfig().updateAudioConfig(validatedUpdates)

    let warning: string | undefined
    const applied = await applyAfterSave(log, 'the audio configuration', async () => {
      const updatedConfig = controllerManager.getConfig().getAudioConfig()

      sendToAllWindows(RENDERER_RECEIVE.AUDIO_CONFIG_UPDATE, updatedConfig)
      log.info('Sent audio:config-update to renderer')

      if (deviceChanged && controllerManager.getIsAudioEnabled()) {
        log.info('Device changed, restarting audio capture...')
        try {
          await controllerManager.disableAudio()
          const restarted = await controllerManager.enableAudio()
          if (!restarted.success) {
            warning = `Saved, but audio capture did not restart: ${restarted.error}`
          }
        } catch (error) {
          log.error('Failed to restart audio with new device:', error)
          // The selection stays saved, and the renderer hears that capture is not running on it.
          warning = `Saved, but audio capture failed to restart: ${
            error instanceof Error ? error.message : String(error)
          }`
        }
      } else {
        // The controller applies it once any enable under way finishes, and ignores it while off.
        await audioOf(controllerManager).updateAudioConfig(updatedConfig)
      }

      if (validatedUpdates.enabled !== undefined) {
        if (validatedUpdates.enabled) {
          const started = await controllerManager.enableAudio()
          if (!started.success) throw new Error(started.error)
        } else {
          await controllerManager.disableAudio()
        }
      }
    })

    return warning ? { ...applied, warning } : applied
  })

  handleInvoke(ipcMain, CONFIG.GET_AUDIO_ENABLED, log, async () => {
    return controllerManager.getIsAudioEnabled()
  })

  handleInvoke(ipcMain, CONFIG.SET_AUDIO_ENABLED, log, async (_, enabled: unknown) => {
    if (typeof enabled !== 'boolean') {
      return { success: false, error: 'enabled must be a boolean' }
    }
    if (enabled) return controllerManager.enableAudio()
    await controllerManager.disableAudio()
    return { success: true }
  })
}
