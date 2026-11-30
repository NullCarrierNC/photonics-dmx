import { handleInvoke } from './handleInvoke'
import { IpcMain } from 'electron'
import { ControllerManager } from '../controllers/ControllerManager'
import type { CueRegistry } from '../../photonics-dmx/cues/registries/CueRegistry'
import { getCueRegistry } from '../../photonics-dmx/cues/registries/cueRegistries'
import { cueDomainBinding } from '../controllers/cueDomainBindings'
import { ipcError } from './ipcResult'
import { LIGHT } from '../../shared/ipcChannels'
import {
  CUE_CONSISTENCY_WINDOW_MS_MAX,
  CUE_CONSISTENCY_WINDOW_MS_MIN,
} from '../../shared/cueConsistencyWindow'
import {
  YARG_CUE_MAX_LIFETIME_MS_DEFAULT,
  YARG_CUE_MAX_LIFETIME_MS_MAX,
} from '../../shared/yargCueLifetime'
import { validateCueGroupSelectionMode, validateNumberInRange } from './inputValidation'
import type { ConfigurationManager } from '../../services/configuration/ConfigurationManager'
import {
  consistencyWindowOf,
  type CueDomain,
  type MotionCueDomain,
} from '../../services/configuration/cueDomainTypes'
import {
  readMotionDomainPrefs,
  readSwitchTimerRange,
  type SwitchTimerDomain,
} from '../controllers/cueRuntimeDomains'
import { createLogger } from '../../shared/logger'
import { RB3_SWITCH_TIMER_SEC_MAX, RB3_SWITCH_TIMER_SEC_MIN } from '../../shared/rb3SwitchTimer'
const log = createLogger('cue-selection-prefs-handlers')

/**
 * One numeric motion tunable of one domain. Each is read, validated, persisted and read back the
 * same way, so all of them are registered from this table rather than as a handler pair apiece.
 */
interface MotionNumberPrefSpec {
  /** Used in log lines only. */
  label: string
  prefsDomain: CueDomain
  field: 'minimumHoldMs' | 'probabilityPercent'
  /** Key the renderer reads the value back under. */
  resultKey: 'minHoldMs' | 'percent'
  max: number
  validationLabel: string
  persist: (config: ConfigurationManager, value: number) => Promise<void>
  channels: { get: string; set: string }
}

/** One motion domain's minimum hold, stored on that domain alone. */
function minimumHoldPref(
  prefsDomain: MotionCueDomain,
  label: string,
  validationLabel: string,
  channels: { get: string; set: string },
): MotionNumberPrefSpec {
  return {
    label,
    prefsDomain,
    field: 'minimumHoldMs',
    resultKey: 'minHoldMs',
    max: 600000,
    validationLabel,
    persist: (config, value) => config.setMotionCueMinimumHoldMs(prefsDomain, value),
    channels,
  }
}

const MOTION_NUMBER_PREFS: readonly MotionNumberPrefSpec[] = [
  minimumHoldPref('yargMotion', 'YARG motion cue min hold', 'motionCueMinimumHoldMs', {
    get: LIGHT.GET_MOTION_CUE_MIN_HOLD_MS,
    set: LIGHT.SET_MOTION_CUE_MIN_HOLD_MS,
  }),
  minimumHoldPref('audioMotion', 'audio motion cue min hold', 'audioMotionCueMinimumHoldMs', {
    get: LIGHT.GET_AUDIO_MOTION_CUE_MIN_HOLD_MS,
    set: LIGHT.SET_AUDIO_MOTION_CUE_MIN_HOLD_MS,
  }),
  minimumHoldPref('rb3Motion', 'RB3 motion cue min hold', 'rb3MotionCueMinimumHoldMs', {
    get: LIGHT.GET_RB3_MOTION_CUE_MIN_HOLD_MS,
    set: LIGHT.SET_RB3_MOTION_CUE_MIN_HOLD_MS,
  }),
  {
    label: 'motion cue probability percent',
    prefsDomain: 'yargMotion',
    field: 'probabilityPercent',
    resultKey: 'percent',
    max: 100,
    validationLabel: 'motionCueProbabilityPercent',
    persist: (config, value) => config.setMotionCueProbabilityPercent(value),
    channels: {
      get: LIGHT.GET_MOTION_CUE_PROBABILITY_PERCENT,
      set: LIGHT.SET_MOTION_CUE_PROBABILITY_PERCENT,
    },
  },
  {
    label: 'audio motion cue probability percent',
    prefsDomain: 'audioMotion',
    field: 'probabilityPercent',
    resultKey: 'percent',
    max: 100,
    validationLabel: 'audioMotionCueProbabilityPercent',
    persist: (config, value) => config.setAudioMotionCueProbabilityPercent(value),
    channels: {
      get: LIGHT.GET_AUDIO_MOTION_CUE_PROBABILITY_PERCENT,
      set: LIGHT.SET_AUDIO_MOTION_CUE_PROBABILITY_PERCENT,
    },
  },
  {
    label: 'RB3 motion cue probability percent',
    prefsDomain: 'rb3Motion',
    field: 'probabilityPercent',
    resultKey: 'percent',
    max: 100,
    validationLabel: 'rb3MotionCueProbabilityPercent',
    persist: (config, value) => config.updateCueDomain('rb3Motion', { probabilityPercent: value }),
    channels: {
      get: LIGHT.GET_RB3_MOTION_CUE_PROBABILITY_PERCENT,
      set: LIGHT.SET_RB3_MOTION_CUE_PROBABILITY_PERCENT,
    },
  },
]

/**
 * One lighting domain's cue-group selection mode. Both domains validate, persist and push to their
 * own registry the same way, so they are registered from this table rather than as a handler pair
 * apiece. Motion selection modes have their own table in motion-group-handlers.
 */
interface LightingSelectionModeSpec {
  /** Used in log lines only. */
  label: string
  prefsDomain: Extract<CueDomain, 'yarg' | 'rb3'>
  /** Coerces the stored value, so the UI and the runtime never disagree about an invalid one. */
  read: (config: ConfigurationManager) => 'oncePerSong' | 'withinSong'
  registry: () => CueRegistry
  channels: { get: string; set: string }
}

const LIGHTING_SELECTION_MODES: readonly LightingSelectionModeSpec[] = [
  {
    label: 'YARG',
    prefsDomain: 'yarg',
    read: (config) => config.getCueGroupSelectionMode(),
    registry: () => getCueRegistry('yarg'),
    channels: {
      get: LIGHT.GET_CUE_GROUP_SELECTION_MODE,
      set: LIGHT.SET_CUE_GROUP_SELECTION_MODE,
    },
  },
  {
    label: 'RB3',
    prefsDomain: 'rb3',
    read: (config) => config.getRb3CueGroupSelectionMode(),
    registry: () => getCueRegistry('rb3'),
    channels: {
      get: LIGHT.GET_RB3_CUE_GROUP_SELECTION_MODE,
      set: LIGHT.SET_RB3_CUE_GROUP_SELECTION_MODE,
    },
  },
]

/**
 * One RB3 switch timer range: the lighting group rotation or the motion re-roll. Each is stored on
 * its own domain and read, validated and persisted the same way.
 */
interface SwitchTimerSpec {
  prefsDomain: SwitchTimerDomain
  /** Prefix of the validation labels, which name the bound that failed. */
  validationLabel: string
  channels: { get: string; set: string }
}

const SWITCH_TIMERS: readonly SwitchTimerSpec[] = [
  {
    prefsDomain: 'rb3',
    validationLabel: 'rb3LightingSwitchTimer',
    channels: {
      get: LIGHT.GET_RB3_LIGHTING_SWITCH_TIMER,
      set: LIGHT.SET_RB3_LIGHTING_SWITCH_TIMER,
    },
  },
  {
    prefsDomain: 'rb3Motion',
    validationLabel: 'rb3MotionCueDuration',
    channels: { get: LIGHT.GET_RB3_MOTION_CUE_DURATION, set: LIGHT.SET_RB3_MOTION_CUE_DURATION },
  },
]

/** The get and set handlers for one switch timer range, each bound 1-600 s and stored ordered. */
function registerSwitchTimerHandlers(
  ipcMain: IpcMain,
  controllerManager: ControllerManager,
  spec: SwitchTimerSpec,
): void {
  // The runtime's own reader, so the preferences UI and the runtime report the same range for a
  // missing key.
  handleInvoke(ipcMain, spec.channels.get, log, async () => {
    return {
      success: true,
      ...readSwitchTimerRange(controllerManager.getConfig(), spec.prefsDomain),
    }
  })

  handleInvoke(ipcMain, spec.channels.set, log, async (_, range: unknown) => {
    const r = range as { min?: unknown; max?: unknown }
    const [lo, hi] = [RB3_SWITCH_TIMER_SEC_MIN, RB3_SWITCH_TIMER_SEC_MAX]
    const minV = validateNumberInRange(r?.min, lo, hi, `${spec.validationLabel}Min`)
    const maxV = validateNumberInRange(r?.max, lo, hi, `${spec.validationLabel}Max`)
    if (!minV.ok) return ipcError(new Error(minV.error))
    if (!maxV.ok) return ipcError(new Error(maxV.error))
    // Keep the range ordered so the countdown draw never inverts.
    const min = Math.min(minV.value, maxV.value)
    const max = Math.max(minV.value, maxV.value)
    await controllerManager
      .getConfig()
      .updateCueDomain(spec.prefsDomain, { cueDurationMin: min, cueDurationMax: max })
    return { success: true, min, max }
  })
}

/**
 * IPC handlers for cue selection preferences (the YARG consistency window, motion min-holds, RB3
 * switch timers, group selection modes), each stored on its own domain.
 * Persists via ConfigurationManager and propagates to CueRegistry where applicable.
 */
export function setupCueSelectionPrefsHandlers(
  ipcMain: IpcMain,
  controllerManager: ControllerManager,
): void {
  // The consistency window is stored on the YARG lighting domain and applied to the YARG registry.
  handleInvoke(ipcMain, LIGHT.SET_CUE_CONSISTENCY_WINDOW, log, async (_, windowMs: unknown) => {
    const validated = validateNumberInRange(
      windowMs,
      CUE_CONSISTENCY_WINDOW_MS_MIN,
      CUE_CONSISTENCY_WINDOW_MS_MAX,
      'cueConsistencyWindow',
    )
    if (!validated.ok) {
      return ipcError(new Error(validated.error))
    }
    const rounded = Math.round(validated.value)
    await controllerManager.getConfig().updateCueDomain('yarg', { consistencyWindowMs: rounded })
    cueDomainBinding('yarg').applyConsistencyWindow?.(rounded)
    return { success: true, windowMs: rounded }
  })

  handleInvoke(ipcMain, LIGHT.GET_CUE_CONSISTENCY_WINDOW, log, async () => {
    const yarg = controllerManager.getConfig().getPreference('cueDomains').yarg
    return { success: true, windowMs: consistencyWindowOf(yarg) }
  })

  for (const spec of MOTION_NUMBER_PREFS) {
    // The runtime's own reader, so the preferences UI and the runtime report the same value for a
    // missing key.
    const read = () =>
      readMotionDomainPrefs(controllerManager.getConfig(), spec.prefsDomain)[spec.field]

    handleInvoke(ipcMain, spec.channels.get, log, async () => {
      return { success: true, [spec.resultKey]: read() }
    })

    handleInvoke(ipcMain, spec.channels.set, log, async (_, value: unknown) => {
      const validated = validateNumberInRange(value, 0, spec.max, spec.validationLabel)
      if (!validated.ok) {
        return ipcError(new Error(validated.error))
      }
      await spec.persist(controllerManager.getConfig(), validated.value)
      return { success: true, [spec.resultKey]: read() }
    })
  }

  handleInvoke(ipcMain, LIGHT.GET_YARG_FALLBACK_CUE_TIME_MS, log, async () => {
    const fallbackMs = controllerManager.getConfig().getPreference('yargFallbackCueTimeMs') ?? 20000
    return { success: true, fallbackMs }
  })

  handleInvoke(ipcMain, LIGHT.SET_YARG_FALLBACK_CUE_TIME_MS, log, async (_, ms: unknown) => {
    const validated = validateNumberInRange(ms, 0, 600000, 'yargFallbackCueTimeMs')
    if (!validated.ok) {
      return ipcError(new Error(validated.error))
    }
    await controllerManager.getConfig().setYargFallbackCueTimeMs(validated.value)
    const fallbackMs = controllerManager.getConfig().getPreference('yargFallbackCueTimeMs') ?? 20000
    return { success: true, fallbackMs }
  })

  const readCueMaxLifetimeMs = () =>
    controllerManager.getConfig().getPreference('yargCueMaxLifetimeMs') ??
    YARG_CUE_MAX_LIFETIME_MS_DEFAULT

  handleInvoke(ipcMain, LIGHT.GET_YARG_CUE_MAX_LIFETIME_MS, log, async () => {
    return { success: true, lifetimeMs: readCueMaxLifetimeMs() }
  })

  handleInvoke(ipcMain, LIGHT.SET_YARG_CUE_MAX_LIFETIME_MS, log, async (_, ms: unknown) => {
    const validated = validateNumberInRange(
      ms,
      0,
      YARG_CUE_MAX_LIFETIME_MS_MAX,
      'yargCueMaxLifetimeMs',
    )
    if (!validated.ok) {
      return ipcError(new Error(validated.error))
    }
    await controllerManager
      .getConfig()
      .setPreference('yargCueMaxLifetimeMs', Math.round(validated.value))
    return { success: true, lifetimeMs: readCueMaxLifetimeMs() }
  })

  for (const spec of SWITCH_TIMERS) {
    registerSwitchTimerHandlers(ipcMain, controllerManager, spec)
  }

  for (const spec of LIGHTING_SELECTION_MODES) {
    handleInvoke(ipcMain, spec.channels.get, log, async () => {
      return { success: true, mode: spec.read(controllerManager.getConfig()) }
    })

    handleInvoke(ipcMain, spec.channels.set, log, async (_, mode: unknown) => {
      const validated = validateCueGroupSelectionMode(mode)
      if (!validated.ok) {
        return ipcError(new Error(validated.error))
      }
      await controllerManager
        .getConfig()
        .updateCueDomain(spec.prefsDomain, { selectionMode: validated.value })
      spec.registry().setCueGroupSelectionMode(validated.value)
      return { success: true, mode: validated.value }
    })
  }
}
