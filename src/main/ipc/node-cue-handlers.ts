import { IpcMain, dialog } from 'electron'
import * as fs from 'fs/promises'
import * as path from 'path'
import { ControllerManager } from '../controllers/ControllerManager'
import { nodeExecutionTelemetry, sendToAllWindows } from '../utils/windowUtils'
import { onRendererGone } from '../utils/rendererGone'
import type {
  NodeCueFile,
  NodeCueKind,
  NodeCueMode,
} from '../../photonics-dmx/cues/types/nodeCueTypes'
import type { CueDomain } from '../../services/configuration/cueDomainTypes'
import { validateNodeCueFile } from '../../photonics-dmx/cues/node/schema/validation'
import {
  cueDomainBinding,
  reconcileAndApplyGroups,
  serializeCueDomainOp,
} from '../controllers/cueDomainBindings'
import { ipcError, validationRefusal } from './ipcResult'
import { NODE_CUES } from '../../shared/ipcChannels'
import { createLogger } from '../../shared/logger'
import { handleInvoke } from './handleInvoke'
import {
  validateCueFileCheckPayload,
  validateCueFilePath,
  validateCueTypesPayload,
  validateImportPickMode,
  validateNodeCueSavePayload,
} from './inputValidation'

const log = createLogger('node-cue-handlers')

const ensureLoader = (controllerManager: ControllerManager) => {
  const loader = controllerManager.getNodeCueLoader()
  if (!loader) {
    throw new Error('Node cue loader is not initialized.')
  }
  return loader
}

/** The cue domain each mode selects a file's cues in, by the kind of cue. */
const SAVED_CUE_DOMAINS: Record<NodeCueMode, Record<NodeCueKind, CueDomain>> = {
  yarg: { lighting: 'yarg', motion: 'yargMotion' },
  rb3: { lighting: 'rb3', motion: 'rb3Motion' },
  audio: { lighting: 'audio', motion: 'audioMotion' },
}

async function persistGroupEnableAfterNodeCueSave(
  controllerManager: ControllerManager,
  mode: NodeCueMode,
  file: NodeCueFile,
): Promise<void> {
  const config = controllerManager.getConfig()
  const kinds = new Set(file.cues.map((cue) => cue.kind))

  // Saving a group opts it in to each domain its cues serve: seed it into the enabled set, then
  // reconcile against the registry so other newly-registered groups are auto-enabled, deregistered
  // ids are dropped, and the known baseline is refreshed.
  for (const kind of kinds) {
    const domain = SAVED_CUE_DOMAINS[mode][kind]
    const binding = cueDomainBinding(domain)
    await serializeCueDomainOp(domain, async () => {
      await reconcileAndApplyGroups(binding, config, [file.group.id])
      binding.afterEnabledChange?.(controllerManager)
    })
    if (binding.changedEvent) {
      sendToAllWindows(binding.changedEvent, undefined)
    }
  }
}

export function setupNodeCueHandlers(ipcMain: IpcMain, controllerManager: ControllerManager): void {
  handleInvoke(ipcMain, NODE_CUES.SET_DEBUG, log, async (_event, enabled: unknown) => {
    if (typeof enabled !== 'boolean') {
      return ipcError('Debug flag must be true or false')
    }
    const loader = ensureLoader(controllerManager)
    loader.setDebugEnabled(enabled)
    nodeExecutionTelemetry.setDebugEnabled(loader.isDebugEnabled())
    return { success: true, enabled: loader.isDebugEnabled() }
  })

  // A window's watches end with its page, when the page closes, reloads or stops running, whether
  // or not it closed them first.
  const watchingWindows = new Set<number>()
  handleInvoke(ipcMain, NODE_CUES.WATCH_EXECUTION, log, async (event, watching: unknown) => {
    if (typeof watching !== 'boolean') {
      return ipcError('Watch flag must be true or false')
    }
    const { sender } = event
    const windowId = sender.id
    if (watching && !watchingWindows.has(windowId)) {
      watchingWindows.add(windowId)
      onRendererGone(sender, () => {
        watchingWindows.delete(windowId)
        nodeExecutionTelemetry.forget(windowId)
      })
    }
    nodeExecutionTelemetry.watch(windowId, watching)
    return { success: true }
  })

  handleInvoke(ipcMain, NODE_CUES.LIST, log, async () => {
    const loader = ensureLoader(controllerManager)
    return loader.getSummary()
  })

  handleInvoke(ipcMain, NODE_CUES.RELOAD, log, async () => {
    const loader = ensureLoader(controllerManager)
    return loader.reload()
  })

  handleInvoke(ipcMain, NODE_CUES.READ, log, async (_event, data: unknown) => {
    const filePath = validateCueFilePath(data)
    if (!filePath.ok) {
      return ipcError(filePath.error)
    }
    const loader = ensureLoader(controllerManager)
    return loader.readFile(filePath.value)
  })

  handleInvoke(ipcMain, NODE_CUES.SAVE, log, async (_event, data: unknown) => {
    const loader = ensureLoader(controllerManager)
    const validation = validateNodeCueSavePayload(data, loader.getModes())
    if (!validation.ok) {
      return { success: false, error: validation.error }
    }
    const payload = validation.value
    const result = await loader.saveFile(payload.mode, payload.filename, payload.content, {
      createOnly: payload.createOnly,
    })
    try {
      await persistGroupEnableAfterNodeCueSave(controllerManager, payload.mode, payload.content)
    } catch (error) {
      // The file is written and loaded by now, so the save stands and the enable failure rides
      // beside it.
      log.error('Enabling the saved cue group failed:', error)
      return { ...result, groupEnableError: ipcError(error).error }
    }
    return result
  })

  handleInvoke(ipcMain, NODE_CUES.DELETE, log, async (_event, data: unknown) => {
    const filePath = validateCueFilePath(data)
    if (!filePath.ok) {
      return ipcError(filePath.error)
    }
    const loader = ensureLoader(controllerManager)
    return loader.deleteFile(filePath.value)
  })

  handleInvoke(ipcMain, NODE_CUES.VALIDATE, log, async (_event, data: unknown) => {
    try {
      const request = validateCueFileCheckPayload(data)
      if (!request.ok) {
        return validationRefusal(request.error)
      }
      if ('content' in request.value) {
        return validateNodeCueFile(request.value.content)
      }
      // readFile rejects invalid JSON or schema, and the canonical validator runs on both
      // branches.
      const loader = ensureLoader(controllerManager)
      return validateNodeCueFile(await loader.readFile(request.value.path))
    } catch (error) {
      return validationRefusal(error)
    }
  })

  handleInvoke(ipcMain, NODE_CUES.GET_CUE_TYPES, log, async (_event, data: unknown) => {
    const loader = ensureLoader(controllerManager)
    const validation = validateCueTypesPayload(data, loader.getModes())
    if (!validation.ok) {
      return { success: false, error: validation.error }
    }
    return loader.getAvailableCueTypes(validation.value.mode, validation.value.kind)
  })

  handleInvoke(ipcMain, NODE_CUES.IMPORT_PICK, log, async (_event, preferredMode?: unknown) => {
    const tab = validateImportPickMode(preferredMode, ensureLoader(controllerManager).getModes())
    if (!tab.ok) {
      return { success: false, error: tab.error }
    }
    const result = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [{ name: 'Node Cue Files', extensions: ['json'] }],
    })

    if (result.canceled || result.filePaths.length === 0) {
      return { success: false, error: 'User cancelled import.', cancelled: true }
    }

    const sourcePath = result.filePaths[0]
    const raw = await fs.readFile(sourcePath, 'utf-8')
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      return { success: false, error: 'That file is not valid JSON.' }
    }
    // A file an older build wrote comes in on the current rules, as it would when loaded.
    await ensureLoader(controllerManager).migrateOlderFile(parsed)
    const validation = validateNodeCueFile(parsed)
    if (!validation.valid) {
      return { success: false, error: validation.errors.join(', ') }
    }

    // The file lands in its own mode's folder, except on the rb3 tab, which re-stamps a
    // YARG-shaped file as rb3. An audio file has no rb3 shape.
    if (tab.value === 'rb3' && validation.data.mode === 'audio') {
      return {
        success: false,
        error: 'Only a YARG or RB3 cue file can be imported on the RB3 tab.',
      }
    }
    const mode: NodeCueMode = tab.value === 'rb3' ? 'rb3' : validation.mode
    return {
      success: true,
      sourceBasename: path.basename(sourcePath),
      mode,
      content: validation.data,
    }
  })

  handleInvoke(ipcMain, NODE_CUES.EXPORT, log, async (_event, data: unknown) => {
    const filePath = validateCueFilePath(data)
    if (!filePath.ok) {
      return ipcError(filePath.error)
    }
    const loader = ensureLoader(controllerManager)
    // Resolve through the loader so the source path used for fs.copyFile is the same
    // rooted path the loader vetted; never copy from the raw IPC string.
    const resolvedSource = loader.resolveCueFilePathForIpc(filePath.value)
    await loader.readFile(resolvedSource) // ensure file is valid/exists

    const result = await dialog.showSaveDialog({
      title: 'Export Node Cue File',
      defaultPath: path.basename(resolvedSource),
      filters: [{ name: 'Node Cue Files', extensions: ['json'] }],
    })

    if (result.canceled || !result.filePath) {
      return { success: false, error: 'User cancelled export.', cancelled: true }
    }

    await fs.copyFile(resolvedSource, result.filePath)
    return { success: true, path: result.filePath }
  })
}
