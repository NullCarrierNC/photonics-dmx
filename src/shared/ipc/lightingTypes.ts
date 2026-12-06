/**
 * Lighting runtime channels: system status, cue groups, network interfaces, test effects and cue simulation.
 *
 * Part of the IpcInvokeMap contract, recomposed in shared/ipcTypes.ts.
 */

import { LIGHT } from '../ipcChannels'
import type { LiveInput } from '../liveInput'
import type { CueType, StarPowerPlayer } from '../../photonics-dmx/cues/types/cueTypes'
import type { CueStateUpdate } from '../../photonics-dmx/cues/registries/CueSelectionPolicy'
import type { Rb3RunningMode } from './listenerTypes'
import type {
  IpcErrorResult,
  IpcSuccessResult,
  MotionCueChangePayload,
  MotionRuntimeDomain,
} from './common'

export interface LightingInvokeMap {
  // ---- Light / senders / simulation ----
  /** The motion cue a domain is running now: a simulation first, else the live handler's pick. */
  [LIGHT.GET_RUNNING_MOTION_CUE]: {
    request: { domain: MotionRuntimeDomain }
    response: MotionCueChangePayload | IpcErrorResult
  }
  [LIGHT.GET_SYSTEM_STATUS]: {
    request: void
    response:
      | {
          success: true
          isYargEnabled: boolean
          isRb3Enabled: boolean
          liveInput: LiveInput | null
          rb3Mode: Rb3RunningMode
          senderStatus: {
            sacn: boolean
            artnet: boolean
            enttecpro: boolean
            opendmx: boolean
            ipc: boolean
          }
          /**
           * The senders on but not reaching the network, each with the error that opened its run.
           */
          notReachingNetwork: Record<string, string>
        }
      | IpcErrorResult
  }
  [LIGHT.GET_CUE_GROUPS]: {
    request: void
    response:
      | Array<{ id: string; name: string; description: string; cueTypes: CueType[] }>
      | IpcErrorResult
  }
  [LIGHT.GET_NETWORK_INTERFACES]: {
    /** The stored sACN interface, to label in the picker. */
    request: string
    response:
      | {
          success: true
          interfaces: Array<{ name: string; value: string; family: string }>
          /** The stored interface as the picker shows it when it is not listed. */
          storedLabel: string
        }
      | (IpcErrorResult & { interfaces: [] })
      | IpcErrorResult
  }
  [LIGHT.START_TEST_EFFECT]: {
    request: {
      effectId: string
      venueSize?: 'NoVenue' | 'Small' | 'Large'
      bpm?: number
      cueGroup?: string
    }
    response: IpcSuccessResult | IpcErrorResult
  }
  [LIGHT.START_RB3_TEST_EFFECT]: {
    request: {
      effectId: string
      venueSize?: 'NoVenue' | 'Small' | 'Large'
      bpm?: number
      cueGroup?: string
    }
    response: IpcSuccessResult | IpcErrorResult
  }
  [LIGHT.SET_RB3_SIM_LED_STATE]: {
    request: { red: number; green: number; blue: number; yellow: number; fog: boolean }
    response: IpcSuccessResult | IpcErrorResult
  }
  [LIGHT.STOP_TEST_EFFECT]: {
    request: void
    response: boolean
  }
  [LIGHT.SIMULATE_BEAT]: {
    request:
      | {
          venueSize?: 'NoVenue' | 'Small' | 'Large'
          bpm?: number
          cueGroup?: string
          effectId?: string | null
        }
      | undefined
    response: boolean
  }
  [LIGHT.SIMULATE_KEYFRAME]: {
    request:
      | {
          venueSize?: 'NoVenue' | 'Small' | 'Large'
          bpm?: number
          cueGroup?: string
          effectId?: string | null
        }
      | undefined
    response: boolean
  }
  [LIGHT.SIMULATE_MEASURE]: {
    request:
      | {
          venueSize?: 'NoVenue' | 'Small' | 'Large'
          bpm?: number
          cueGroup?: string
          effectId?: string | null
        }
      | undefined
    response: boolean
  }
  [LIGHT.SIMULATE_POST_PROCESSING]: {
    request: { state: string }
    response: boolean
  }
  [LIGHT.SIMULATE_INSTRUMENT_NOTE]: {
    request: {
      instrument: string
      noteType: string
      venueSize?: 'NoVenue' | 'Small' | 'Large'
      bpm?: number
      cueGroup?: string
      effectId?: string | null
    }
    response: IpcSuccessResult | IpcErrorResult
  }
  [LIGHT.SIMULATE_STAR_POWER]: {
    request: {
      player: StarPowerPlayer
      active: boolean
      players?: StarPowerPlayer
      venueSize?: 'NoVenue' | 'Small' | 'Large'
      bpm?: number
      cueGroup?: string
      effectId?: string | null
    }
    response: IpcSuccessResult | IpcErrorResult
  }
  [LIGHT.GET_AVAILABLE_CUES]: {
    request: string | undefined
    response:
      | Array<{
          id: string
          yargDescription: string
          rb3Description: string
          groupName: string
        }>
      | IpcErrorResult
  }
  [LIGHT.GET_AVAILABLE_AUDIO_CUES]: {
    request: string | undefined
    response: Array<{ id: string; description: string }> | IpcErrorResult
  }
  [LIGHT.GET_AVAILABLE_RB3_CUES]: {
    request: string | undefined
    response:
      | Array<{
          id: string
          yargDescription: string
          rb3Description: string
          groupName: string
        }>
      | IpcErrorResult
  }
  [LIGHT.GET_AUDIO_CUE_GROUPS]: {
    request: void
    response:
      | Array<{ id: string; name: string; description: string; hasGameModeCue: boolean }>
      | IpcErrorResult
  }
  [LIGHT.GET_CUE_SOURCE_GROUP]: {
    request: CueType
    response: ({ success: true } & CueStateUpdate) | IpcErrorResult
  }
}
