/**
 * App shell calls: lifecycle, windows, app info, system status and the OS shell.
 */
import { CONFIG, LIFECYCLE, LIGHT, RENDERER_SEND, SHELL, WINDOW } from '../../../shared/ipcChannels'
import type { RendererLogEntry } from '../../../shared/rendererLog'
import { orThrow } from './ipcResult'

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

export const getLifecyclePhase = () =>
  window.api.invoke(LIFECYCLE.GET_PHASE, undefined).then(orThrow)

export const retryControllerInit = () => window.api.invoke(LIFECYCLE.RETRY_INIT, undefined)

// ---------------------------------------------------------------------------
// Window management
// ---------------------------------------------------------------------------

export const openCueEditorWindow = () => window.api.invoke(WINDOW.OPEN_CUE_EDITOR, undefined)

export const openAudioPreviewWindow = () => window.api.invoke(WINDOW.OPEN_AUDIO_PREVIEW, undefined)

export const closeAudioPreviewWindow = () =>
  window.api.invoke(WINDOW.CLOSE_AUDIO_PREVIEW, undefined)

export const openDmxPreviewWindow = () => window.api.invoke(WINDOW.OPEN_DMX_PREVIEW, undefined)

export const closeDmxPreviewWindow = () => window.api.invoke(WINDOW.CLOSE_DMX_PREVIEW, undefined)

export const getPopOutWindows = () =>
  window.api.invoke(WINDOW.GET_POP_OUTS, undefined).then(orThrow)

/** Tells main whether this page holds unsaved changes, so a Quit asks about it first. */
export const reportUnsavedChanges = (unsaved: boolean) =>
  window.api.sendToMain(RENDERER_SEND.UNSAVED_CHANGES, unsaved)

/** Hands a page warning or error to main for the log file. */
export const forwardLogEntry = (entry: RendererLogEntry) =>
  window.api.sendToMain(RENDERER_SEND.LOG_ENTRY, entry)

// ---------------------------------------------------------------------------
// App information
// ---------------------------------------------------------------------------

export const getAppVersion = () =>
  window.api.invoke(CONFIG.GET_APP_VERSION, undefined).then(orThrow)

export const getValidationErrors = () =>
  window.api.invoke(CONFIG.GET_VALIDATION_ERRORS, undefined).then(orThrow)

export const getCorruptRecoveryEvents = () =>
  window.api.invoke(CONFIG.GET_CORRUPT_RECOVERY_EVENTS, undefined).then(orThrow)

// ---------------------------------------------------------------------------
// System status
// ---------------------------------------------------------------------------

export const getSystemStatus = () => window.api.invoke(LIGHT.GET_SYSTEM_STATUS, undefined)

// ---------------------------------------------------------------------------
// Shell
// ---------------------------------------------------------------------------

export const showItemInFolder = (filePath: string) =>
  window.api.invoke(SHELL.SHOW_ITEM_IN_FOLDER, filePath)

export const openPath = (filePath: string) => window.api.invoke(SHELL.OPEN_PATH, filePath)
