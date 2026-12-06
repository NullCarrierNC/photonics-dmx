/**
 * Push and fire-and-forget channel contracts:
 *   IpcSendMap         renderer to main, fire-and-forget (ipcMain.on / ipcRenderer.send)
 *   IpcEventMap        main to renderer push (webContents.send / ipcRenderer.on)
 *   IpcRendererSendMap renderer to main one-way push (audio data streaming)
 *
 * State mutations with user-visible failure belong on IpcInvokeMap instead, so the renderer
 * can branch on a result.
 */

import { CUE, LIGHT, RENDERER_RECEIVE, RENDERER_SEND } from '../ipcChannels'
import type { MasterOutputSnapshot } from '../../photonics-dmx/controllers/MasterOutputState'
import type { BlackoutShortcutBinding } from '../blackoutShortcut'
import type { DmxFixture } from '../../photonics-dmx/types'
import type { DmxAccessory } from '../../photonics-dmx/types/accessories'
import type { AccessoryStateView } from '../../photonics-dmx/controllers/AccessoryRuntime'
import type { NoticesSnapshot, PacketFormatWarning } from '../notices'
import type { Rb3RunningMode } from './listenerTypes'
import type { LiveInput } from '../liveInput'
import type { ConsoleState } from './senderTypes'
import type { RendererLogEntry } from '../rendererLog'
import type { CueData } from '../../photonics-dmx/cues/types/cueTypes'
import type { CueStateUpdate } from '../../photonics-dmx/cues/registries/CueSelectionPolicy'
import type { NodeCueListSummary } from '../../photonics-dmx/cues/node/loader/NodeCueLoader'
import type { EffectListSummary } from '../../photonics-dmx/cues/node/loader/EffectLoader'
import type {
  AudioConfig,
  AudioGameModeConfig,
  AudioGameModeSchedulePayload,
  AudioLightingData,
} from '../../photonics-dmx/listeners/Audio/AudioTypes'
import type { Rb3GameModeSchedulePayload } from '../../photonics-dmx/processors/Rb3GameModeManager'
import type { CueLifetimeSchedulePayload } from '../../photonics-dmx/listeners/YARG/cueLifetime'
import type {
  DmxValuesPayload,
  LifecyclePhase,
  MotionCueChangePayload,
  PopOutWindows,
} from './common'

export interface IpcSendMap {
  [CUE.SET_LISTEN_CUE_DATA]: boolean
  [LIGHT.CONSOLE_SEND_DMX]: { rigId: string; buffer: Record<number, number> }
}

export type IpcSendChannel = keyof IpcSendMap

// ---------------------------------------------------------------------------
// IpcEventMap: main → renderer push channels (webContents.send / ipcRenderer.on)
// ---------------------------------------------------------------------------

/** A cue state update as main sends it, with the name of the group it came from. */
export interface CueStateUpdatePayload extends CueStateUpdate {
  groupName: string | null
}

export interface NodeExecutionPayload {
  type: 'activated' | 'deactivated'
  cueId: string
  nodeId: string
  timestamp: number
}

export interface NodeCueRuntimeErrorPayload {
  /** Graph the error came from (cue: `${groupId}:${cueId}`, effect: the effect definition id),
   *  matching the editor's currentGraphId (as {@link NodeExecutionPayload.cueId} does) so the highlight
   *  can be scoped to the open graph. Optional: emitters without graph context omit it, and consumers
   *  must still surface an unattributed error rather than drop it. */
  graphId?: string
  /** Id of the node that threw, for editor highlighting. */
  nodeId: string
  /** Human-readable error message (no longer prefixed with the node id). */
  message: string
}

/** Whether a network sender has an open run of sends that did not reach the network. */
export interface SenderNetworkStatePayload {
  sender: string
  /** True while the run is open. The sender stays on and keeps sending through it. */
  failing: boolean
  /** The error that opened the run, while it is open. */
  error?: string
}

/** An RB3E problem for every window. A warning leaves the listener running. */
export interface Rb3ErrorPayload {
  type: string
  message: string
  /** The listener stopped, so its switch goes off. */
  autoDisabled?: boolean
  severity?: 'error' | 'warning'
}

export interface AudioErrorPayload {
  type: string
  message: string
  /** Audio is off, so its switch goes off. */
  autoDisabled?: boolean
}

export interface IpcEventMap {
  [RENDERER_RECEIVE.SENDER_START_FAILED]: { sender: string; error: string }
  [RENDERER_RECEIVE.SENDER_ERROR]: string
  [RENDERER_RECEIVE.SENDER_NETWORK_ERROR]: { sender: string; error: string; autoDisabled: boolean }
  [RENDERER_RECEIVE.SENDER_NETWORK_STATE]: SenderNetworkStatePayload
  [RENDERER_RECEIVE.YARG_ERROR]: {
    type: string
    message: string
    autoDisabled?: boolean
    severity?: 'error' | 'warning'
    datagramVersion?: number
  }
  [RENDERER_RECEIVE.RB3_ERROR]: Rb3ErrorPayload
  [RENDERER_RECEIVE.AUDIO_ERROR]: AudioErrorPayload
  [RENDERER_RECEIVE.CONTROLLERS_RESTARTED]: undefined
  [RENDERER_RECEIVE.DMX_RIGS_CHANGED]: undefined
  [RENDERER_RECEIVE.MY_LIGHTS_CHANGED]: DmxFixture[]
  [RENDERER_RECEIVE.CONFIG_RECOVERY_QUEUED]: undefined
  [RENDERER_RECEIVE.NOTICES_CHANGED]: NoticesSnapshot
  [RENDERER_RECEIVE.NOTICES_OPEN_PAGE]: undefined
  [RENDERER_RECEIVE.PACKET_FORMAT_WARNINGS]: PacketFormatWarning[]
  [RENDERER_RECEIVE.MASTER_OUTPUT_CHANGED]: MasterOutputSnapshot
  [RENDERER_RECEIVE.BLACKOUT_SHORTCUT_CHANGED]: BlackoutShortcutBinding
  [RENDERER_RECEIVE.ACCESSORIES_CHANGED]: DmxAccessory[]
  [RENDERER_RECEIVE.ACCESSORY_STATES_CHANGED]: AccessoryStateView[]
  [RENDERER_RECEIVE.AUDIO_ENABLE]: AudioConfig
  [RENDERER_RECEIVE.AUDIO_DISABLE]: undefined
  /** `liveInput` is the input that owns the rig once audio has started or stopped. */
  [RENDERER_RECEIVE.AUDIO_ENABLED_CHANGED]: { enabled: boolean; liveInput: LiveInput | null }
  /** `liveInput` is the input that owns the rig once the listener has started or stopped. */
  [RENDERER_RECEIVE.LISTENER_ENABLED_CHANGED]:
    | { listener: 'yarg'; enabled: boolean; liveInput: LiveInput | null }
    | { listener: 'rb3'; enabled: boolean; mode: Rb3RunningMode; liveInput: LiveInput | null }
  [RENDERER_RECEIVE.AUDIO_CONFIG_UPDATE]: AudioConfig | undefined
  [RENDERER_RECEIVE.AUDIO_GAME_MODE_UPDATE]: AudioGameModeConfig
  [RENDERER_RECEIVE.YARG_CUE_GROUPS_CHANGED]: undefined
  [RENDERER_RECEIVE.AUDIO_CUE_GROUPS_CHANGED]: undefined
  [RENDERER_RECEIVE.RB3_CUE_GROUPS_CHANGED]: undefined
  [RENDERER_RECEIVE.YARG_MOTION_CUE_GROUPS_CHANGED]: undefined
  [RENDERER_RECEIVE.RB3_MOTION_CUE_GROUPS_CHANGED]: undefined
  [RENDERER_RECEIVE.AUDIO_MOTION_CUE_GROUPS_CHANGED]: undefined
  [RENDERER_RECEIVE.MOTION_ENABLED_CHANGED]: boolean
  [RENDERER_RECEIVE.AUDIO_MOTION_CUE_CHANGE]: MotionCueChangePayload
  [RENDERER_RECEIVE.YARG_MOTION_CUE_CHANGE]: MotionCueChangePayload
  [RENDERER_RECEIVE.RB3_MOTION_CUE_CHANGE]: MotionCueChangePayload
  [RENDERER_RECEIVE.AUDIO_GAME_MODE_CUE_CHANGE]: { activeCueType: string }
  [RENDERER_RECEIVE.AUDIO_GAME_MODE_DEADLINE]: AudioGameModeSchedulePayload
  [RENDERER_RECEIVE.RB3_GAME_MODE_CUE_CHANGE]: { groupId: string | null }
  [RENDERER_RECEIVE.RB3_GAME_MODE_DEADLINE]: Rb3GameModeSchedulePayload
  [RENDERER_RECEIVE.YARG_CUE_LIFETIME_DEADLINE]: CueLifetimeSchedulePayload
  [RENDERER_RECEIVE.AUDIO_STROBE_STATE]: {
    active: boolean
    /** The name of the strobe cue playing, null when none is. */
    strobeCueLabel: string | null
  }
  [RENDERER_RECEIVE.AUDIO_DATA_MIRROR]: AudioLightingData
  [RENDERER_RECEIVE.POP_OUTS_CHANGED]: PopOutWindows
  [RENDERER_RECEIVE.CUE_STATE_UPDATE]: CueStateUpdatePayload
  [RENDERER_RECEIVE.DMX_VALUES]: DmxValuesPayload
  [RENDERER_RECEIVE.CUE_HANDLED]: CueData
  [RENDERER_RECEIVE.NODE_CUES_CHANGED]: NodeCueListSummary
  [RENDERER_RECEIVE.EFFECTS_CHANGED]: EffectListSummary
  [RENDERER_RECEIVE.DEBUG_LOG]: {
    message: string
    variables: Array<{ name: string; value: unknown }>
    timestamp: number
  }
  /** One frame of node visits, in the order each node lit and went dark. */
  [RENDERER_RECEIVE.NODE_EXECUTION]: NodeExecutionPayload[]
  [RENDERER_RECEIVE.NODE_CUE_RUNTIME_ERROR]: NodeCueRuntimeErrorPayload
  [RENDERER_RECEIVE.LIFECYCLE_PHASE_CHANGED]: LifecyclePhase
  [RENDERER_RECEIVE.CONSOLE_LEFT]: { reason: string }
  [RENDERER_RECEIVE.CONSOLE_ACTIVE_CHANGED]: ConsoleState
}

export type IpcEventChannel = keyof IpcEventMap

// ---------------------------------------------------------------------------
// IpcRendererSendMap: renderer → main one-way push (audio data streaming)
// ---------------------------------------------------------------------------

export interface IpcRendererSendMap {
  [RENDERER_SEND.AUDIO_DATA]: AudioLightingData
  [RENDERER_SEND.UNSAVED_CHANGES]: boolean
  [RENDERER_SEND.LOG_ENTRY]: RendererLogEntry
}

export type IpcRendererSendChannel = keyof IpcRendererSendMap
