import type { WireSenderId } from '../../photonics-dmx/types'

/**
 * Response shapes and payload types shared by more than one IPC domain module.
 *
 * Invoke (ipcMain.handle) conventions:
 * - Read-only / query channels may return a plain DTO, null, or a typed union.
 * - State-changing and validation-gated channels should return IpcSuccessResult, { success: true, ... }
 *   with a payload, or IpcErrorResult, so the renderer can branch on result.success without
 *   treating thrown errors as a second control path.
 * - Use ipcError() / ipcSuccess() from main/ipc/ipcResult in handlers. Throw only for unexpected
 *   failures, and document channels that still reject.
 */

/** The accessory channel values each DMX adapter carries, for adapters an accessory routes to. */
export type AccessoryPreviewValues = Partial<Record<WireSenderId, Record<number, number>>>

export interface IpcErrorResult {
  success: false
  error: string
  /** Set when the user dismissed a file dialog, which is no failure to report. */
  cancelled?: true
}

export type IpcSuccessResult = { success: true }

/**
 * A save that landed, followed by a controller restart. `restartError` says the restart failed,
 * which leaves the saved data in place and the lifecycle on its failed phase.
 */
export type IpcSavedResult = IpcSuccessResult & { restartError?: string }

/**
 * A write that landed, followed by applying it to the running app. `applyError` says the apply
 * failed, which leaves the written value in place for the next start to pick up.
 */
export type IpcAppliedResult = IpcSuccessResult & { applyError?: string }

/** The three inputs that run a motion cue of their own. */
export type MotionRuntimeDomain = 'yarg' | 'rb3' | 'audio'

/**
 * What a domain's motion layer is doing: the motion cue being run, how it was chosen, and whether a
 * pinned cue was unavailable so a random one plays instead. `ref` is null when no motion cue runs.
 * Pushed on the domain's motion-change channel and answered by the running-motion-cue query.
 */
export type MotionCueChangePayload = {
  ref: { groupId: string; cueId: string } | null
  source: 'manual' | 'auto' | 'cleared'
  manualFallback: boolean
}

/**
 * Runtime lifecycle phases for the main-process controller graph.
 * Owned by `ControllerManager`, mirrored here so the renderer can disable actions outside `running`.
 */
export type LifecyclePhase =
  | 'initializing'
  | 'running'
  | 'restarting'
  | 'consoleMode'
  | 'failed'
  | 'shuttingDown'
  | 'stopped'

/** Which of the pop-out windows are open. */
export interface PopOutWindows {
  dmxPreview: boolean
  audioPreview: boolean
}

/**
 * Payload sent from the publisher to the renderer over `RENDERER_RECEIVE.DMX_VALUES`.
 *
 * Tagged union mirroring the publisher's two modes:
 *  - `kind: 'rigs'`, normal cue-driven output. One channel buffer per currently-active rig,
 *    keyed by rig id. Each rig's buffer is independent (matches what would go on its routed
 *    wire sender), so previewing a single rig is always correct even when rigs share channel
 *    numbers across separate physical universes.
 *  - `kind: 'manual'`, the DMX Console takeover, the fault hold, the master blackout and the
 *    shutdown blackout. A flat universe buffer, which the renderer treats as a loopback of what
 *    was just sent on every wire slot.
 *
 * Consumers select between modes via discriminated narrowing on `kind`.
 */
export type DmxValuesPayload =
  | {
      kind: 'rigs'
      rigBuffers: Record<string, Record<number, number>>
      /** The DMX accessory channels by adapter, present while any accessory is enabled. */
      accessories?: AccessoryPreviewValues
    }
  | { kind: 'manual'; buffer: Record<number, number> }
