/**
 * Application shell channels: rig transfer, lifecycle phase, editor windows, OS shell handoff and
 * website notices.
 *
 * Part of the IpcInvokeMap contract, recomposed in shared/ipcTypes.ts.
 */

import { RIGS, WINDOW, SHELL, LIFECYCLE, NOTICES } from '../ipcChannels'
import type { DmxFixture, DmxRig } from '../../photonics-dmx/types'
import type { NoticeCheckResult, NoticesSnapshot } from '../notices'
import type { IpcErrorResult, IpcSuccessResult, LifecyclePhase, PopOutWindows } from './common'

export interface AppShellInvokeMap {
  // ---- Rigs (import / export) ----
  [RIGS.EXPORT]: {
    request: string // rigId
    response: { success: true; path: string } | IpcErrorResult
  }
  [RIGS.IMPORT_PICK]: {
    request: void
    response:
      | {
          success: true
          sourceBasename: string
          rig: DmxRig
          templates: DmxFixture[]
          /**
           * Fixture values the file held that could not be used as stored and were reset or
           * dropped.
           */
          repairs: string[]
        }
      | IpcErrorResult
  }

  // ---- Lifecycle ----
  [LIFECYCLE.GET_PHASE]: {
    request: void
    response: LifecyclePhase | IpcErrorResult
  }
  [LIFECYCLE.RETRY_INIT]: {
    request: void
    response: IpcSuccessResult | IpcErrorResult
  }

  // ---- Window ----
  [WINDOW.OPEN_CUE_EDITOR]: {
    request: void
    response: IpcSuccessResult | IpcErrorResult
  }
  [WINDOW.OPEN_AUDIO_PREVIEW]: {
    request: void
    response: IpcSuccessResult | IpcErrorResult
  }
  [WINDOW.CLOSE_AUDIO_PREVIEW]: {
    request: void
    response: IpcSuccessResult | IpcErrorResult
  }
  [WINDOW.OPEN_DMX_PREVIEW]: {
    request: void
    response: IpcSuccessResult | IpcErrorResult
  }
  [WINDOW.CLOSE_DMX_PREVIEW]: {
    request: void
    response: IpcSuccessResult | IpcErrorResult
  }
  [WINDOW.GET_POP_OUTS]: {
    request: void
    response: PopOutWindows | IpcErrorResult
  }

  // ---- Shell ----
  [SHELL.SHOW_ITEM_IN_FOLDER]: {
    request: string
    response: IpcSuccessResult | IpcErrorResult
  }
  [SHELL.OPEN_PATH]: {
    request: string
    response: IpcSuccessResult | IpcErrorResult
  }

  // ---- Notices ----
  [NOTICES.GET_STATE]: {
    request: void
    response: NoticesSnapshot | IpcErrorResult
  }
  [NOTICES.CHECK_NOW]: {
    request: void
    response: NoticeCheckResult | IpcErrorResult
  }
  [NOTICES.MARK_READ]: {
    request: number // notice id
    response: IpcSuccessResult | IpcErrorResult
  }
  [NOTICES.OPEN_LINK]: {
    request: number // notice id
    response: IpcSuccessResult | IpcErrorResult
  }
  [NOTICES.GET_IMAGE]: {
    /** The notice id. Answers a data URL, or null when the notice has no image to show. */
    request: number
    response: string | null | IpcErrorResult
  }
  [NOTICES.SET_ENABLED]: {
    request: boolean
    response: IpcSuccessResult | IpcErrorResult
  }
}
