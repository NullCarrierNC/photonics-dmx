import { IpcMain } from 'electron'
import { ControllerManager } from '../../controllers/ControllerManager'
import { sendToAllWindows } from '../../utils/windowUtils'
import {
  cueDomainBinding,
  reconcileAndApplyGroups,
  serializeCueDomainOp,
  type CueDomainRegistryBinding,
} from '../../controllers/cueDomainBindings'
import { applyAfterSave, ipcError } from '../ipcResult'
import { CONFIG } from '../../../shared/ipcChannels'
import {
  validateOptionalStringArray,
  validateDisabledCuesMap,
  validatePreferredCueList,
  validateCueDomain,
  validateCueGroupWeightsPayload,
} from '../inputValidation'
import { createLogger } from '../../../shared/logger'
import { handleInvoke, handlePersistingInvoke } from '../handleInvoke'
const log = createLogger('cue-selection-handlers')

interface CueGroupDomainSpec {
  /** Shared registry binding (registered-ids / setEnabled / setDisabled) for this domain. */
  binding: CueDomainRegistryBinding
  channels: {
    getEnabled: string
    setEnabled: string
    getDisabled: string
    setDisabled: string
  }
  disabledLabel: string
  /** Preferred Cue List channels, for a domain whose binding rolls one. */
  preferredChannels?: { get: string; set: string }
  /** SET-disabled side effect (refresh selection); runs after disabled is applied. */
  afterSetDisabled?: (controllerManager: ControllerManager) => void
}

/**
 * Register the enabled-groups and disabled-cues IPC handlers for one cue domain. The
 * enabled-groups getter reconciles stored prefs against the registry (auto-enabling new groups,
 * dropping deregistered ones), persists the result, and applies it; the setters validate, persist,
 * apply, and broadcast. Every domain shares this reconcile and apply flow via its registry binding.
 */
function registerCueGroupDomain(
  ipcMain: IpcMain,
  controllerManager: ControllerManager,
  spec: CueGroupDomainSpec,
): void {
  const { binding } = spec
  const { domain } = binding

  const serialize = <T>(op: () => Promise<T>): Promise<T> => serializeCueDomainOp(domain, op)

  handleInvoke(ipcMain, spec.channels.getEnabled, log, () =>
    serialize(async () => {
      const config = controllerManager.getConfig()
      const reconciled = await reconcileAndApplyGroups(binding, config)
      return reconciled.enabled
    }),
  )

  handlePersistingInvoke(ipcMain, spec.channels.setEnabled, log, (_, groupIds: unknown) =>
    serialize(async () => {
      try {
        const validation = validateOptionalStringArray(groupIds, 'groupIds')
        if (!validation.ok) {
          return { success: false, error: validation.error }
        }
        const config = controllerManager.getConfig()
        await config.updateCueDomain(domain, { enabledGroups: validation.value })
        log.info(`Updated ${domain} enabled cue groups:`, validation.value)
        return await applyAfterSave(log, `the enabled ${domain} cue groups`, () => {
          binding.setEnabled(validation.value)
          binding.setDisabled(config.getPreference('cueDomains')[domain].disabledCues)
          binding.afterEnabledChange?.(controllerManager)
          if (binding.changedEvent) {
            sendToAllWindows(binding.changedEvent, undefined)
          }
        })
      } catch (error) {
        log.error(`Error setting enabled ${domain} cue groups:`, error)
        return ipcError(error)
      }
    }),
  )

  handleInvoke(ipcMain, spec.channels.getDisabled, log, () =>
    serialize(async () => {
      const disabled = controllerManager.getConfig().getPreference('cueDomains')[
        domain
      ].disabledCues
      binding.setDisabled(disabled)
      return disabled
    }),
  )

  handlePersistingInvoke(ipcMain, spec.channels.setDisabled, log, (_, payload: unknown) =>
    serialize(async () => {
      try {
        const validation = validateDisabledCuesMap(payload, spec.disabledLabel)
        if (!validation.ok) {
          return { success: false, error: validation.error }
        }
        const config = controllerManager.getConfig()
        await config.updateCueDomain(domain, { disabledCues: validation.value })
        return await applyAfterSave(log, `the disabled ${domain} cues`, () => {
          binding.setDisabled(validation.value)
          spec.afterSetDisabled?.(controllerManager)
          if (binding.changedEvent) {
            sendToAllWindows(binding.changedEvent, undefined)
          }
        })
      } catch (error) {
        log.error(`Error setting disabled ${domain} cues:`, error)
        return ipcError(error)
      }
    }),
  )

  if (spec.preferredChannels) {
    registerPreferredCueListHandlers(ipcMain, controllerManager, binding, spec.preferredChannels)
  }
}

/**
 * Register the Preferred Cue List getter and setter for one cue domain. The setter validates,
 * persists, applies the list to the registry and broadcasts the domain's change event.
 */
function registerPreferredCueListHandlers(
  ipcMain: IpcMain,
  controllerManager: ControllerManager,
  binding: CueDomainRegistryBinding,
  channels: { get: string; set: string },
): void {
  const { domain } = binding
  const serialize = <T>(op: () => Promise<T>): Promise<T> => serializeCueDomainOp(domain, op)

  handleInvoke(ipcMain, channels.get, log, () =>
    serialize(
      async () =>
        controllerManager.getConfig().getPreference('cueDomains')[domain].preferredCueList ?? [],
    ),
  )

  handlePersistingInvoke(ipcMain, channels.set, log, (_, payload: unknown) =>
    serialize(async () => {
      try {
        const validation = validatePreferredCueList(payload)
        if (!validation.ok) {
          return { success: false, error: validation.error }
        }
        const config = controllerManager.getConfig()
        await config.updateCueDomain(domain, { preferredCueList: validation.value })
        return await applyAfterSave(log, `the preferred ${domain} cues`, () => {
          binding.setPreferredCueList?.(validation.value)
          if (binding.changedEvent) {
            sendToAllWindows(binding.changedEvent, undefined)
          }
        })
      } catch (error) {
        log.error(`Error setting preferred ${domain} cues:`, error)
        return ipcError(error)
      }
    }),
  )
}

/** The refusal for a domain whose binding picks no groups by weight. */
const unweightedDomain = (domain: string) => ({
  success: false as const,
  error: `${domain} does not pick its groups by weight`,
})

/**
 * Register the group weights getter and setter, which take the cue domain they act on and refuse
 * a domain whose binding declares no weights setter. The setter validates, persists, applies the
 * weights to the domain's registry and broadcasts its change event.
 */
function registerGroupWeightHandlers(ipcMain: IpcMain, controllerManager: ControllerManager): void {
  handleInvoke(ipcMain, CONFIG.GET_CUE_GROUP_WEIGHTS, log, async (_, payload: unknown) => {
    const domain = validateCueDomain(payload)
    if (!domain.ok) {
      return { success: false, error: domain.error }
    }
    if (!cueDomainBinding(domain.value).setGroupWeights) {
      return unweightedDomain(domain.value)
    }
    return serializeCueDomainOp(
      domain.value,
      async () =>
        controllerManager.getConfig().getPreference('cueDomains')[domain.value].groupWeights ?? {},
    )
  })

  handlePersistingInvoke(
    ipcMain,
    CONFIG.SET_CUE_GROUP_WEIGHTS,
    log,
    async (_, payload: unknown) => {
      const validation = validateCueGroupWeightsPayload(payload)
      if (!validation.ok) {
        return { success: false, error: validation.error }
      }
      const { domain, weights } = validation.value
      const binding = cueDomainBinding(domain)
      const { setGroupWeights } = binding
      if (!setGroupWeights) {
        return unweightedDomain(domain)
      }
      return serializeCueDomainOp(domain, async () => {
        try {
          await controllerManager.getConfig().updateCueDomain(domain, { groupWeights: weights })
          return await applyAfterSave(log, `the ${domain} group weights`, () => {
            setGroupWeights(weights)
            if (binding.changedEvent) {
              sendToAllWindows(binding.changedEvent, undefined)
            }
          })
        } catch (error) {
          log.error(`Error setting ${domain} group weights:`, error)
          return ipcError(error)
        }
      })
    },
  )
}

export function registerCueSelectionConfigHandlers(
  ipcMain: IpcMain,
  controllerManager: ControllerManager,
): void {
  const specs: CueGroupDomainSpec[] = [
    {
      binding: cueDomainBinding('yarg'),
      channels: {
        getEnabled: CONFIG.GET_ENABLED_CUE_GROUPS,
        setEnabled: CONFIG.SET_ENABLED_CUE_GROUPS,
        getDisabled: CONFIG.GET_DISABLED_YARG_CUES,
        setDisabled: CONFIG.SET_DISABLED_YARG_CUES,
      },
      disabledLabel: 'disabledYargCues',
      preferredChannels: {
        get: CONFIG.GET_PREFERRED_YARG_CUES,
        set: CONFIG.SET_PREFERRED_YARG_CUES,
      },
    },
    {
      binding: cueDomainBinding('audio'),
      channels: {
        getEnabled: CONFIG.GET_ENABLED_AUDIO_CUE_GROUPS,
        setEnabled: CONFIG.SET_ENABLED_AUDIO_CUE_GROUPS,
        getDisabled: CONFIG.GET_DISABLED_AUDIO_CUES,
        setDisabled: CONFIG.SET_DISABLED_AUDIO_CUES,
      },
      disabledLabel: 'disabledAudioCues',
      afterSetDisabled: (cm) => cm.refreshAudioCueSelection(),
    },
    {
      binding: cueDomainBinding('yargMotion'),
      channels: {
        getEnabled: CONFIG.GET_ENABLED_YARG_MOTION_CUE_GROUPS,
        setEnabled: CONFIG.SET_ENABLED_YARG_MOTION_CUE_GROUPS,
        getDisabled: CONFIG.GET_DISABLED_YARG_MOTION_CUES,
        setDisabled: CONFIG.SET_DISABLED_YARG_MOTION_CUES,
      },
      disabledLabel: 'disabledYargMotionCues',
    },
    {
      binding: cueDomainBinding('audioMotion'),
      channels: {
        getEnabled: CONFIG.GET_ENABLED_AUDIO_MOTION_CUE_GROUPS,
        setEnabled: CONFIG.SET_ENABLED_AUDIO_MOTION_CUE_GROUPS,
        getDisabled: CONFIG.GET_DISABLED_AUDIO_MOTION_CUES,
        setDisabled: CONFIG.SET_DISABLED_AUDIO_MOTION_CUES,
      },
      disabledLabel: 'disabledAudioMotionCues',
    },
    {
      binding: cueDomainBinding('rb3'),
      channels: {
        getEnabled: CONFIG.GET_ENABLED_RB3_CUE_GROUPS,
        setEnabled: CONFIG.SET_ENABLED_RB3_CUE_GROUPS,
        getDisabled: CONFIG.GET_DISABLED_RB3_CUES,
        setDisabled: CONFIG.SET_DISABLED_RB3_CUES,
      },
      disabledLabel: 'disabledRb3Cues',
      afterSetDisabled: (cm) => cm.refreshRb3CueSelection(),
    },
    {
      binding: cueDomainBinding('rb3Motion'),
      channels: {
        getEnabled: CONFIG.GET_ENABLED_RB3_MOTION_CUE_GROUPS,
        setEnabled: CONFIG.SET_ENABLED_RB3_MOTION_CUE_GROUPS,
        getDisabled: CONFIG.GET_DISABLED_RB3_MOTION_CUES,
        setDisabled: CONFIG.SET_DISABLED_RB3_MOTION_CUES,
      },
      disabledLabel: 'disabledRb3MotionCues',
    },
  ]

  for (const spec of specs) {
    registerCueGroupDomain(ipcMain, controllerManager, spec)
  }
  registerGroupWeightHandlers(ipcMain, controllerManager)
}
