/**
 * Wire sender and DMX console channels: sACN and Art-Net configuration, sender enable state and manual console control.
 *
 * Part of the IpcInvokeMap contract, recomposed in shared/ipcTypes.ts.
 */

import { LIGHT } from '../ipcChannels'
import type { FixtureConfig, SenderConfig } from '../../photonics-dmx/types'
import type {
  MasterOutputSnapshot,
  MasterOutputUpdate,
} from '../../photonics-dmx/controllers/MasterOutputState'
import type { AccessoryStateView } from '../../photonics-dmx/controllers/AccessoryRuntime'
import type { AccessoryKeyBinding } from '../../photonics-dmx/types/accessories'
import type { IpcErrorResult, IpcSavedResult, IpcSuccessResult } from './common'

/** Whether the DMX console is open or opening, and the rig it is open on once it has one. */
export interface ConsoleState {
  active: boolean
  rigId: string | null
}

export interface SenderInvokeMap {
  [LIGHT.UPDATE_SACN_CONFIG]: {
    request: {
      universe?: number
      networkInterface?: string
      useUnicast?: boolean
      unicastDestination?: string
      refreshRateHz?: number
    }
    response: IpcSuccessResult | IpcErrorResult
  }
  [LIGHT.UPDATE_ARTNET_CONFIG]: {
    request: {
      host: string
      universe: number
      net: number
      subnet: number
      port: number
      refreshRateHz?: number
    }
    response: IpcSuccessResult | IpcErrorResult
  }
  [LIGHT.UPDATE_ENTTEC_CONFIG]: {
    request: {
      devicePath: string
      dmxSpeed?: number
    }
    response: IpcSuccessResult | IpcErrorResult
  }
  [LIGHT.SENDER_ENABLE]: {
    request: SenderConfig
    response: IpcSuccessResult | IpcErrorResult
  }
  [LIGHT.SENDER_DISABLE]: {
    request: { sender: string }
    response: IpcSuccessResult | IpcErrorResult
  }
  [LIGHT.GET_MASTER_OUTPUT]: {
    request: void
    response: MasterOutputSnapshot | IpcErrorResult
  }
  /**
   * Partial update: omitted fields are left alone, so the fader and the two toggles can each
   * drive the channel without reading the others first. The response is the resulting state, so a
   * clamped level corrects the UI rather than leaving it out of step with the rig.
   */
  [LIGHT.SET_MASTER_OUTPUT]: {
    request: MasterOutputUpdate
    response: (IpcSuccessResult & { state: MasterOutputSnapshot }) | IpcErrorResult
  }
  [LIGHT.CONSOLE_ENABLE]: {
    request: { rigId: string }
    response: IpcSuccessResult | IpcErrorResult
  }
  [LIGHT.CONSOLE_DISABLE]: {
    request: void
    response: IpcSuccessResult | IpcErrorResult
  }
  [LIGHT.GET_CONSOLE_ACTIVE]: {
    request: void
    response: ConsoleState | IpcErrorResult
  }
  [LIGHT.GET_ACCESSORY_STATES]: {
    request: void
    response: AccessoryStateView[] | IpcErrorResult
  }
  /**
   * The Test button pressed or released. A press fires one accessory until the release, up to its
   * max duration, refused while the gate or blackout holds it off.
   */
  [LIGHT.TEST_ACCESSORY]: {
    request: { id: string; edge: 'down' | 'up' }
    response: IpcSuccessResult | IpcErrorResult
  }
  /**
   * A key trigger pressed or released in a Photonics window. `trigger` indexes its triggers, and
   * `binding` is the key that trigger had in the window's list.
   */
  [LIGHT.ACCESSORY_KEY_EDGE]: {
    request: { id: string; trigger: number; binding: AccessoryKeyBinding; edge: 'down' | 'up' }
    response: IpcSuccessResult | IpcErrorResult
  }
  [LIGHT.CONSOLE_SET_FIXTURE_CONFIG]: {
    request: {
      rigId: string
      lightId: string
      fixtureId: string
      config: Partial<FixtureConfig>
    }
    response: IpcSavedResult | IpcErrorResult
  }
}
