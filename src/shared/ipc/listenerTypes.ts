/**
 * Game listener channels: enabling and disabling the YARG and RB3E network listeners.
 *
 * Part of the IpcInvokeMap contract, recomposed in shared/ipcTypes.ts.
 */

import { CUE } from '../ipcChannels'
import type { IpcErrorResult, IpcSuccessResult } from './common'
import type { PacketFormatWarning } from '../notices'
import type { ProcessingMode } from '../../photonics-dmx/processors/ProcessorManager'
import type { CueLifetimeSchedulePayload } from '../../photonics-dmx/listeners/YARG/cueLifetime'

/** The processing mode of the running RB3 session, or 'none' while RB3 is off. */
export type Rb3RunningMode = ProcessingMode | 'none'

export interface ListenerInvokeMap {
  // ---- Cue / listeners ----
  [CUE.YARG_LISTENER_ENABLED]: {
    request: void
    response: IpcSuccessResult | IpcErrorResult
  }
  [CUE.YARG_LISTENER_DISABLED]: {
    request: void
    response: IpcSuccessResult | IpcErrorResult
  }
  [CUE.RB3E_LISTENER_ENABLED]: {
    request: void
    response: IpcSuccessResult | IpcErrorResult
  }
  [CUE.RB3E_LISTENER_DISABLED]: {
    request: void
    response: IpcSuccessResult | IpcErrorResult
  }
  [CUE.DISABLE_YARG]: {
    request: void
    response: IpcSuccessResult | IpcErrorResult
  }
  [CUE.DISABLE_RB3]: {
    request: void
    response: IpcSuccessResult | IpcErrorResult
  }
  [CUE.RB3E_GET_MODE]: {
    request: void
    response: Rb3RunningMode | IpcErrorResult
  }
  [CUE.RB3E_GET_STATS]: {
    request: void
    response: Record<string, unknown> | null | IpcErrorResult
  }
  /** The packet format warnings main holds now, as PACKET_FORMAT_WARNINGS announces them. */
  [CUE.GET_PACKET_FORMAT_WARNINGS]: {
    request: void
    response: PacketFormatWarning[] | IpcErrorResult
  }
  /** The Max Cue Time countdown main last announced on YARG_CUE_LIFETIME_DEADLINE. */
  [CUE.GET_YARG_CUE_LIFETIME]: {
    request: void
    response: CueLifetimeSchedulePayload | IpcErrorResult
  }
}
