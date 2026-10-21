/**
 * Stored configuration channels: preferences, light library, lighting layout, rigs and audio config.
 *
 * Part of the IpcInvokeMap contract, recomposed in shared/ipcTypes.ts.
 */

import { CONFIG } from '../ipcChannels'
import type { AudioCueType } from '../../photonics-dmx/cues/types/audioCueTypes'
import type { PreferredCueEntry } from '../../photonics-dmx/cues/registries/preferredCueRoll'
import type { CueDomain } from '../../services/configuration/cueDomainTypes'
import type { CueGroupWeights } from '../cueGroupWeights'
import type { AppPreferences } from '../../services/configuration/ConfigurationManager'
import type { ConfigCorruptInfo } from '../../services/configuration/configCorruptTypes'
import type { DmxFixture, DmxRig } from '../../photonics-dmx/types'
import type { DmxAccessory } from '../../photonics-dmx/types/accessories'
import type {
  AudioConfig,
  AudioGameModeConfig,
} from '../../photonics-dmx/listeners/Audio/AudioTypes'
import type { IpcAppliedResult, IpcErrorResult, IpcSavedResult, IpcSuccessResult } from './common'

/**
 * What a startup load of the cue or effect files has to tell the user: files it refused, changes
 * it made and saved to files an older build wrote, files it read differently and left as they are
 * on disk, and files whose names Windows cannot hold.
 */
export interface CueFileLoadReport {
  source: 'node-cue' | 'effect'
  errors: string[]
  migrations: string[]
  unsaved: string[]
  renames: string[]
}

export interface ConfigInvokeMap {
  // ---- Config ----
  [CONFIG.GET_LIGHT_LIBRARY]: {
    request: void
    response: DmxFixture[] | IpcErrorResult
  }
  [CONFIG.GET_MY_LIGHTS]: {
    request: void
    response: DmxFixture[] | IpcErrorResult
  }
  [CONFIG.SAVE_MY_LIGHTS]: {
    request: DmxFixture[]
    response: IpcSavedResult | IpcErrorResult
  }
  [CONFIG.GET_ACCESSORIES]: {
    request: void
    response: DmxAccessory[] | IpcErrorResult
  }
  [CONFIG.SAVE_ACCESSORIES]: {
    request: DmxAccessory[]
    response: IpcSuccessResult | IpcErrorResult
  }
  [CONFIG.GET_DMX_RIGS]: {
    request: void
    response: DmxRig[] | IpcErrorResult
  }
  [CONFIG.GET_DMX_RIG]: {
    request: string
    response: DmxRig | undefined | IpcErrorResult
  }
  [CONFIG.GET_ACTIVE_RIGS]: {
    request: void
    response: DmxRig[] | IpcErrorResult
  }
  [CONFIG.SAVE_DMX_RIG]: {
    request: DmxRig
    response: IpcSavedResult | IpcErrorResult
  }
  [CONFIG.DELETE_DMX_RIG]: {
    request: string
    response: IpcSavedResult | IpcErrorResult
  }
  [CONFIG.GET_APP_VERSION]: {
    request: void
    response: string | IpcErrorResult
  }
  [CONFIG.GET_VALIDATION_ERRORS]: {
    request: void
    response: CueFileLoadReport[] | IpcErrorResult
  }
  [CONFIG.GET_CORRUPT_RECOVERY_EVENTS]: {
    request: void
    response: { files: ConfigCorruptInfo[] } | IpcErrorResult
  }
  [CONFIG.GET_PREFS]: {
    request: void
    response: AppPreferences | IpcErrorResult
  }
  [CONFIG.SAVE_PREFS]: {
    request: Partial<AppPreferences>
    response: IpcAppliedResult | IpcErrorResult
  }
  [CONFIG.GET_ENABLED_CUE_GROUPS]: {
    request: void
    response: string[] | IpcErrorResult
  }
  [CONFIG.SET_ENABLED_CUE_GROUPS]: {
    request: string[]
    response: IpcAppliedResult | IpcErrorResult
  }
  [CONFIG.GET_CLOCK_RATE]: {
    request: void
    response: { success: true; clockRate: number } | IpcErrorResult
  }
  [CONFIG.SET_CLOCK_RATE]: {
    request: number
    response: IpcSavedResult | IpcErrorResult
  }
  [CONFIG.GET_AUDIO_CONFIG]: {
    request: void
    response: AudioConfig | undefined | IpcErrorResult
  }
  [CONFIG.SAVE_AUDIO_CONFIG]: {
    request: Partial<AudioConfig>
    // success reports persistence. `warning` carries a runtime problem that did not stop the
    // save, such as capture failing to restart on the newly selected device.
    response: (IpcAppliedResult & { warning?: string }) | IpcErrorResult
  }
  [CONFIG.GET_AUDIO_ENABLED]: {
    request: void
    response: boolean | IpcErrorResult
  }
  [CONFIG.SET_AUDIO_ENABLED]: {
    request: boolean
    response: IpcSuccessResult | IpcErrorResult
  }
  [CONFIG.GET_ENABLED_AUDIO_CUE_GROUPS]: {
    request: void
    response: string[] | IpcErrorResult
  }
  [CONFIG.SET_ENABLED_AUDIO_CUE_GROUPS]: {
    request: string[]
    response: IpcAppliedResult | IpcErrorResult
  }
  [CONFIG.GET_DISABLED_YARG_CUES]: {
    request: void
    response: Record<string, string[]> | IpcErrorResult
  }
  [CONFIG.SET_DISABLED_YARG_CUES]: {
    request: Record<string, string[]>
    response: IpcAppliedResult | IpcErrorResult
  }
  [CONFIG.GET_PREFERRED_YARG_CUES]: {
    request: void
    response: PreferredCueEntry[] | IpcErrorResult
  }
  [CONFIG.SET_PREFERRED_YARG_CUES]: {
    request: PreferredCueEntry[]
    response: IpcAppliedResult | IpcErrorResult
  }
  [CONFIG.GET_CUE_GROUP_WEIGHTS]: {
    request: CueDomain
    response: CueGroupWeights | IpcErrorResult
  }
  [CONFIG.SET_CUE_GROUP_WEIGHTS]: {
    request: { domain: CueDomain; weights: CueGroupWeights }
    response: IpcAppliedResult | IpcErrorResult
  }
  [CONFIG.GET_DISABLED_AUDIO_CUES]: {
    request: void
    response: Record<string, string[]> | IpcErrorResult
  }
  [CONFIG.SET_DISABLED_AUDIO_CUES]: {
    request: Record<string, string[]>
    response: IpcAppliedResult | IpcErrorResult
  }
  [CONFIG.GET_ENABLED_YARG_MOTION_CUE_GROUPS]: {
    request: void
    response: string[] | IpcErrorResult
  }
  [CONFIG.SET_ENABLED_YARG_MOTION_CUE_GROUPS]: {
    request: string[]
    response: IpcAppliedResult | IpcErrorResult
  }
  [CONFIG.GET_DISABLED_YARG_MOTION_CUES]: {
    request: void
    response: Record<string, string[]> | IpcErrorResult
  }
  [CONFIG.SET_DISABLED_YARG_MOTION_CUES]: {
    request: Record<string, string[]>
    response: IpcAppliedResult | IpcErrorResult
  }
  [CONFIG.GET_ENABLED_AUDIO_MOTION_CUE_GROUPS]: {
    request: void
    response: string[] | IpcErrorResult
  }
  [CONFIG.SET_ENABLED_AUDIO_MOTION_CUE_GROUPS]: {
    request: string[]
    response: IpcAppliedResult | IpcErrorResult
  }
  [CONFIG.GET_DISABLED_AUDIO_MOTION_CUES]: {
    request: void
    response: Record<string, string[]> | IpcErrorResult
  }
  [CONFIG.SET_DISABLED_AUDIO_MOTION_CUES]: {
    request: Record<string, string[]>
    response: IpcAppliedResult | IpcErrorResult
  }
  [CONFIG.GET_ENABLED_RB3_CUE_GROUPS]: {
    request: void
    response: string[] | IpcErrorResult
  }
  [CONFIG.SET_ENABLED_RB3_CUE_GROUPS]: {
    request: string[]
    response: IpcAppliedResult | IpcErrorResult
  }
  [CONFIG.GET_DISABLED_RB3_CUES]: {
    request: void
    response: Record<string, string[]> | IpcErrorResult
  }
  [CONFIG.SET_DISABLED_RB3_CUES]: {
    request: Record<string, string[]>
    response: IpcAppliedResult | IpcErrorResult
  }
  [CONFIG.GET_ENABLED_RB3_MOTION_CUE_GROUPS]: {
    request: void
    response: string[] | IpcErrorResult
  }
  [CONFIG.SET_ENABLED_RB3_MOTION_CUE_GROUPS]: {
    request: string[]
    response: IpcAppliedResult | IpcErrorResult
  }
  [CONFIG.GET_DISABLED_RB3_MOTION_CUES]: {
    request: void
    response: Record<string, string[]> | IpcErrorResult
  }
  [CONFIG.SET_DISABLED_RB3_MOTION_CUES]: {
    request: Record<string, string[]>
    response: IpcAppliedResult | IpcErrorResult
  }
  [CONFIG.GET_AUDIO_REACTIVE_CUES]: {
    request: void
    response:
      | {
          success: true
          activeCueType: AudioCueType
          secondaryCueType: AudioCueType | null
          cues: Array<{
            id: AudioCueType
            label: string
            description: string
            groupId: string
            groupName: string
            groupDescription: string
          }>
        }
      | (IpcErrorResult & { activeCueType: null; secondaryCueType: null; cues: [] })
      | IpcErrorResult
  }
  [CONFIG.SET_ACTIVE_AUDIO_CUE]: {
    request: AudioCueType
    response: IpcSuccessResult | IpcErrorResult
  }
  [CONFIG.GET_AUDIO_GAME_MODE]: {
    request: void
    response: AudioGameModeConfig | IpcErrorResult
  }
  [CONFIG.SET_AUDIO_GAME_MODE]: {
    request: Partial<AudioGameModeConfig>
    response: { success: true; config: AudioGameModeConfig } | (IpcErrorResult & { success: false })
  }
  [CONFIG.GET_MOTION_ENABLED]: {
    request: void
    response: boolean | IpcErrorResult
  }
  [CONFIG.SET_MOTION_ENABLED]: {
    request: boolean
    response: IpcAppliedResult | IpcErrorResult
  }
  [CONFIG.GET_ACTIVE_AUDIO_MOTION_CUE]: {
    request: void
    response: { groupId: string; cueId: string } | null | IpcErrorResult
  }
  [CONFIG.SET_ACTIVE_AUDIO_MOTION_CUE]: {
    request: { groupId: string; cueId: string } | null
    response: IpcAppliedResult | IpcErrorResult
  }
  [CONFIG.GET_ACTIVE_YARG_MOTION_CUE]: {
    request: void
    response: { groupId: string; cueId: string } | null | IpcErrorResult
  }
  [CONFIG.SET_ACTIVE_YARG_MOTION_CUE]: {
    request: { groupId: string; cueId: string } | null
    response: IpcAppliedResult | IpcErrorResult
  }
  [CONFIG.GET_ACTIVE_RB3_MOTION_CUE]: {
    request: void
    response: { groupId: string; cueId: string } | null | IpcErrorResult
  }
  [CONFIG.SET_ACTIVE_RB3_MOTION_CUE]: {
    request: { groupId: string; cueId: string } | null
    response: IpcAppliedResult | IpcErrorResult
  }
  [CONFIG.GET_STAGE_KIT_PRIORITY]: {
    request: void
    response: 'prefer-for-tracked' | 'random' | 'never' | IpcErrorResult
  }
  [CONFIG.SET_STAGE_KIT_PRIORITY]: {
    request: 'prefer-for-tracked' | 'random' | 'never'
    response: IpcAppliedResult | IpcErrorResult
  }
}
