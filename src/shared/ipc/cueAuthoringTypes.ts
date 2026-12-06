/**
 * Node cue and effect file management: listing, reading, saving, validating, import and export.
 *
 * Part of the IpcInvokeMap contract, recomposed in shared/ipcTypes.ts.
 */

import { NODE_CUES, EFFECTS } from '../ipcChannels'
import type {
  NodeCueFile,
  NodeCueMode,
  NodeCueKind,
  EffectFile,
  EffectMode,
} from '../../photonics-dmx/cues/types/nodeCueTypes'
import type {
  NodeCueListSummary,
  NodeCueLoadResult,
} from '../../photonics-dmx/cues/node/loader/NodeCueLoader'
import type {
  EffectListSummary,
  EffectLoadResult,
} from '../../photonics-dmx/cues/node/loader/EffectLoader'
import type { IpcErrorResult } from './common'

export interface CueAuthoringInvokeMap {
  // ---- Node cues ----
  [NODE_CUES.SET_DEBUG]: {
    request: boolean
    response: { success: true; enabled: boolean } | IpcErrorResult
  }
  /** Open (`true`) or close one watch of node execution for the asking window. */
  [NODE_CUES.WATCH_EXECUTION]: {
    request: boolean
    response: { success: true } | IpcErrorResult
  }
  [NODE_CUES.LIST]: {
    request: void
    response: NodeCueListSummary | IpcErrorResult
  }
  [NODE_CUES.RELOAD]: {
    request: void
    response: NodeCueLoadResult | IpcErrorResult
  }
  [NODE_CUES.READ]: {
    request: string
    response: NodeCueFile | IpcErrorResult
  }
  [NODE_CUES.SAVE]: {
    /** `createOnly` refuses a filename already taken in the mode's folder. */
    request: { mode: NodeCueMode; filename: string; content: NodeCueFile; createOnly?: boolean }
    /** `groupEnableError` says the file saved but opting its group in failed. */
    response: { success: true; path: string; groupEnableError?: string } | IpcErrorResult
  }
  [NODE_CUES.DELETE]: {
    request: string
    response: { success: true; path: string } | IpcErrorResult
  }
  [NODE_CUES.VALIDATE]: {
    request: { path?: string; content?: NodeCueFile }
    response:
      | { valid: true; data: NodeCueFile; errors: string[]; mode: NodeCueMode }
      | { valid: false; errors: string[] }
  }
  [NODE_CUES.GET_CUE_TYPES]: {
    request: { mode: NodeCueMode; kind?: NodeCueKind }
    response: string[] | IpcErrorResult
  }
  [NODE_CUES.IMPORT_PICK]: {
    /** The tab the import is picked from. The response's `mode` is the folder it saves into. */
    request: NodeCueMode | undefined
    response:
      | { success: true; sourceBasename: string; mode: NodeCueMode; content: NodeCueFile }
      | IpcErrorResult
  }
  [NODE_CUES.EXPORT]: {
    request: string
    response: { success: true; path: string } | IpcErrorResult
  }

  // ---- Effects ----
  [EFFECTS.LIST]: {
    request: void
    response: EffectListSummary | IpcErrorResult
  }
  [EFFECTS.RELOAD]: {
    request: void
    response: EffectLoadResult | IpcErrorResult
  }
  [EFFECTS.READ]: {
    request: string
    response: EffectFile | IpcErrorResult
  }
  [EFFECTS.SAVE]: {
    /** `createOnly` refuses a filename already taken in the mode's folder. */
    request: { mode: EffectMode; filename: string; content: EffectFile; createOnly?: boolean }
    response: { success: true; path: string } | IpcErrorResult
  }
  [EFFECTS.DELETE]: {
    request: string
    response: { success: true; path: string } | IpcErrorResult
  }
  [EFFECTS.VALIDATE]: {
    request: { path?: string; content?: EffectFile }
    response:
      | { valid: true; data: EffectFile; errors: string[]; mode: EffectMode }
      | { valid: false; errors: string[] }
  }
  [EFFECTS.IMPORT_PICK]: {
    /** The tab the import is picked from. The response's `mode` is the folder it saves into. */
    request: EffectMode | undefined
    response:
      | { success: true; sourceBasename: string; mode: EffectMode; content: EffectFile }
      | IpcErrorResult
  }
  [EFFECTS.EXPORT]: {
    request: string
    response: { success: true; path: string } | IpcErrorResult
  }
}
