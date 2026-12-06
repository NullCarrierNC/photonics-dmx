import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { NodeCueFileSummary } from '../../../../../photonics-dmx/cues/node/loader/NodeCueLoader'
import type {
  AudioNodeCueDefinition,
  NodeCueFile,
  NodeCueKind,
  NodeCueMode,
  NetNodeCueDefinition,
  EffectFile,
  EffectMode,
  YargEffectDefinition,
  AudioEffectDefinition,
} from '../../../../../photonics-dmx/cues/types/nodeCueTypes'
import {
  getNodeCueTypes,
  listNodeCueFiles,
  listEffectFiles,
  pickEffectImportFile,
  pickNodeCueImportFile,
  saveEffectFile,
  saveNodeCueFile,
  validateEffect,
  validateNodeCue,
} from '../../../ipcApi'
import { wasCancelled } from '../../../ipc/ipcResult'
import { addIpcListener, removeIpcListener } from '../../../utils/ipcHelpers'
import { RENDERER_RECEIVE } from '../../../../../shared/ipcChannels'
import {
  clearStoredLastFilePath,
  getLastActiveMode,
  getLastFilePathForMode,
  getLastItemIdForMode,
  fileModeForModeKey,
  getStoredLastFilePath,
  modeKeyFor,
  resolveModeTarget,
  setLastActiveMode,
  setLastFilePathForMode,
  setLastItemIdForMode,
  setStoredLastFilePath,
} from './useLastCueFilePath'
import { resolveCueKindSelection } from '../lib/cueKindSync'
import type { EditorDocument, EditorMode } from '../lib/types'
import type { EffectFileSummary } from '../../../../../photonics-dmx/cues/node/loader/EffectLoader'
import { useCueFileIO } from './useCueFileIO'
import { useCueCrud } from './useCueCrud'
import { useCueMetadata } from './useCueMetadata'
import {
  asImportedFile,
  basenamesLower,
  effectModeFor,
  groupIdsLower,
  importedCueFile,
  isCueTypeSelectable,
  suggestNonConflictingGroupId,
} from '../lib/cueUtils'
import { createLogger } from '../../../../../shared/logger'
const log = createLogger('useCueFiles')

export type PendingCueEditorImport =
  | {
      kind: 'cue'
      sourceBasename: string
      saveMode: NodeCueMode
      suggestedGroupId: string
      content: NodeCueFile
    }
  | {
      kind: 'effect'
      sourceBasename: string
      saveMode: EffectMode
      suggestedGroupId: string
      content: EffectFile
    }

type UseCueFilesParams = {
  loadCueIntoFlow: (
    cue:
      | NetNodeCueDefinition
      | AudioNodeCueDefinition
      | YargEffectDefinition
      | AudioEffectDefinition
      | null,
  ) => void
  getUpdatedDocument: () => EditorDocument | null
  onSaveSuccess?: (message: string) => void
  onError?: (message: string) => void
}

const useCueFiles = ({
  loadCueIntoFlow,
  getUpdatedDocument,
  onSaveSuccess,
  onError,
}: UseCueFilesParams) => {
  const [files, setFiles] = useState<NodeCueFileSummary[]>([])
  const [effectFiles, setEffectFiles] = useState<EffectFileSummary[]>([])
  const [mode, setMode] = useState<NodeCueMode>(() => {
    const stored = getLastActiveMode()
    if (stored?.startsWith('audio')) return 'audio'
    if (stored?.startsWith('rb3')) return 'rb3'
    return 'yarg'
  })
  const [cueKind, setCueKind] = useState<NodeCueKind>(() => {
    const stored = getLastActiveMode()
    return stored === 'yarg-motion-cue' ||
      stored === 'audio-motion-cue' ||
      stored === 'rb3-motion-cue'
      ? 'motion'
      : 'lighting'
  })
  const [editorMode, setEditorMode] = useState<EditorMode>(() => {
    const stored = getLastActiveMode()
    if (stored) return stored.endsWith('-effect') ? 'effect' : 'cue'
    return 'cue'
  })
  const [editorDoc, setEditorDoc] = useState<EditorDocument | null>(null)
  const [selectedCueId, setSelectedCueId] = useState<string | null>(null)
  const [filename, setFilename] = useState<string>('untitled.json')
  const [availableCueTypes, setAvailableCueTypes] = useState<string[]>([])
  const [validationErrors, setValidationErrors] = useState<string[]>([])
  const [isDirty, setIsDirty] = useState<boolean>(false)
  const [pendingImport, setPendingImport] = useState<PendingCueEditorImport | null>(null)
  const restoredLastFileRef = useRef<boolean>(false)
  const lastStoredFilePathRef = useRef<string | null>(getStoredLastFilePath())

  const activeMode: NodeCueMode = editorDoc?.file.mode ?? mode

  const refreshFiles = useCallback(async () => {
    try {
      const summary = await listNodeCueFiles()
      setFiles([...summary.yarg, ...summary.audio, ...summary.rb3])
    } catch (error) {
      log.error('Failed to list node cue files', error)
    }
  }, [])

  const refreshEffectFiles = useCallback(async () => {
    try {
      const summary = await listEffectFiles()
      setEffectFiles([...summary.yarg, ...summary.audio])
    } catch (error) {
      log.error('Failed to list effect files', error)
    }
  }, [])

  const rememberLastFilePath = useCallback((path: string | null) => {
    if (!path) return
    setStoredLastFilePath(path)
    lastStoredFilePathRef.current = path
  }, [])

  const clearLastFilePath = useCallback(() => {
    clearStoredLastFilePath()
    lastStoredFilePathRef.current = null
  }, [])

  const fileIO = useCueFileIO({
    editorDoc,
    setEditorDoc,
    filename,
    setFilename,
    selectedCueId,
    setSelectedCueId,
    cueKind,
    setMode,
    setCueKind,
    setValidationErrors,
    setIsDirty,
    loadCueIntoFlow,
    getUpdatedDocument,
    rememberLastFilePath,
    clearLastFilePath,
    refreshFiles,
    refreshEffectFiles,
    onSaveSuccess,
    onSaveError: onError,
    lastStoredFilePathRef,
  })

  const crud = useCueCrud({
    editorDoc,
    setEditorDoc,
    selectedCueId,
    setSelectedCueId,
    setFilename,
    mode,
    editorMode,
    cueKind,
    files,
    effectFiles,
    setValidationErrors,
    setIsDirty,
    setCueKind,
    loadCueIntoFlow,
    getUpdatedDocument,
    supersedeReads: fileIO.supersedeReads,
    rememberLastFilePath,
    refreshFiles: fileIO.refreshFiles,
    refreshEffectFiles: fileIO.refreshEffectFiles,
    onError,
  })

  // The files already in the folder a new or imported file saves into.
  const newFileFolder = useMemo(
    () =>
      editorMode === 'effect'
        ? effectFiles.filter((f) => f.mode === mode)
        : files.filter((f) => f.mode === mode),
    [editorMode, effectFiles, files, mode],
  )
  const importFolder = useMemo(() => {
    if (!pendingImport) return []
    return pendingImport.kind === 'effect'
      ? effectFiles.filter((f) => f.mode === pendingImport.saveMode)
      : files.filter((f) => f.mode === pendingImport.saveMode)
  }, [pendingImport, effectFiles, files])

  const existingGroupIdsForNewFileModal = useMemo(
    () => groupIdsLower(newFileFolder),
    [newFileFolder],
  )
  const existingFilenamesLowerForNewFileModal = useMemo(
    () => basenamesLower(newFileFolder),
    [newFileFolder],
  )
  const existingGroupIdsForImportModal = useMemo(() => groupIdsLower(importFolder), [importFolder])
  const existingFilenamesLowerForImportModal = useMemo(
    () => basenamesLower(importFolder),
    [importFolder],
  )

  const handleImport = useCallback(async () => {
    try {
      if (editorMode === 'effect') {
        const result = await pickEffectImportFile(effectModeFor(mode))
        if (!result.success) {
          if (!wasCancelled(result)) {
            onError?.(result.error)
          }
          return
        }
        const taken = new Set(
          effectFiles
            .filter((f) => f.mode === result.mode)
            .map((f) => f.groupId.trim().toLowerCase()),
        )
        const suggestedGroupId = suggestNonConflictingGroupId(result.content.group.id, taken)
        setPendingImport({
          kind: 'effect',
          sourceBasename: result.sourceBasename,
          saveMode: result.mode,
          suggestedGroupId,
          content: result.content,
        })
      } else {
        const result = await pickNodeCueImportFile(mode)
        if (!result.success) {
          if (!wasCancelled(result)) {
            onError?.(result.error)
          }
          return
        }
        const taken = new Set(
          files.filter((f) => f.mode === result.mode).map((f) => f.groupId.trim().toLowerCase()),
        )
        const suggestedGroupId = suggestNonConflictingGroupId(result.content.group.id, taken)
        setPendingImport({
          kind: 'cue',
          sourceBasename: result.sourceBasename,
          saveMode: result.mode,
          suggestedGroupId,
          content: result.content,
        })
      }
    } catch (error) {
      log.error('Failed to import a cue file', error)
      onError?.(`Failed to import: ${error instanceof Error ? error.message : String(error)}`)
    }
  }, [editorMode, mode, effectFiles, files, onError])

  const clearPendingImport = useCallback(() => {
    setPendingImport(null)
  }, [])

  const commitPendingImport = useCallback(
    async (saveFilename: string, groupId: string) => {
      if (!pendingImport) {
        return
      }
      try {
        if (pendingImport.kind === 'cue') {
          const cuePayload = importedCueFile(
            pendingImport.content,
            pendingImport.saveMode,
            groupId.trim(),
          )
          if (!cuePayload) {
            onError?.('Only a YARG or RB3 cue file can be imported on the RB3 tab.')
            return
          }
          const validation = await validateNodeCue({ content: cuePayload })
          if (!validation.valid) {
            onError?.(`Import validation failed: ${validation.errors.join(', ')}`)
            return
          }
          const response = await saveNodeCueFile({
            mode: cuePayload.mode,
            filename: saveFilename,
            content: cuePayload,
            createOnly: true,
          })
          if (!response.success) {
            onError?.(`Failed to save imported cue: ${response.error}`)
            return
          }
          await refreshFiles()
          const summaryList = await listNodeCueFiles()
          const flat = [...summaryList.yarg, ...summaryList.audio, ...summaryList.rb3]
          const summary = flat.find((s) => s.path === response.path)
          if (summary) {
            await fileIO.selectFile(summary)
          }
          onSaveSuccess?.(`Cue imported: ${saveFilename}`)
        } else {
          const effectPayload = asImportedFile(pendingImport.content, groupId.trim())
          const validation = await validateEffect({ content: effectPayload })
          if (!validation.valid) {
            onError?.(`Import validation failed: ${validation.errors.join(', ')}`)
            return
          }
          const response = await saveEffectFile({
            mode: effectPayload.mode,
            filename: saveFilename,
            content: effectPayload,
            createOnly: true,
          })
          if (!response.success) {
            onError?.(`Failed to save imported effect: ${response.error}`)
            return
          }
          await refreshEffectFiles()
          const summaryList = await listEffectFiles()
          const flat = [...summaryList.yarg, ...summaryList.audio]
          const summary = flat.find((s) => s.path === response.path)
          if (summary) {
            await fileIO.selectEffectFile(summary)
          }
          onSaveSuccess?.(`Effect imported: ${saveFilename}`)
        }
        setPendingImport(null)
      } catch (error) {
        log.error('Failed to commit import', error)
        onError?.(error instanceof Error ? error.message : String(error))
      }
    },
    [pendingImport, fileIO, onError, onSaveSuccess, refreshFiles, refreshEffectFiles],
  )

  const metadata = useCueMetadata({
    editorDoc,
    setEditorDoc,
    selectedCueId,
    setIsDirty,
  })

  const currentCueDefinition = useMemo(() => {
    if (!editorDoc || !selectedCueId || editorDoc.mode !== 'cue') return null
    const cueFile = editorDoc.file
    return cueFile.cues.find((cue) => cue.id === selectedCueId) ?? null
  }, [editorDoc, selectedCueId])

  const currentEffectDefinition = useMemo(() => {
    if (!editorDoc || !selectedCueId || editorDoc.mode !== 'effect') return null
    const effectFile = editorDoc.file
    return effectFile.effects.find((effect) => effect.id === selectedCueId) ?? null
  }, [editorDoc, selectedCueId])

  const groupedFiles = useMemo(
    () => ({
      yarg: files.filter((file) => file.mode === 'yarg'),
      audio: files.filter((file) => file.mode === 'audio'),
      rb3: files.filter((file) => file.mode === 'rb3'),
    }),
    [files],
  )

  const groupedEffectFiles = useMemo(
    () => ({
      yarg: effectFiles.filter((file) => file.mode === 'yarg'),
      audio: effectFiles.filter((file) => file.mode === 'audio'),
    }),
    [effectFiles],
  )

  const handleModeChange = useCallback(
    (nextMode: string) => {
      const { isEffect, cueMode, nextKind, modeKey } = resolveModeTarget(nextMode)
      fileIO.supersedeReads()

      setMode(cueMode)
      if (!isEffect) {
        setCueKind(nextKind)
      }
      setEditorMode(isEffect ? 'effect' : 'cue')
      setLastActiveMode(modeKey)

      const storedPath = getLastFilePathForMode(modeKey)
      const preferredItemId = getLastItemIdForMode(modeKey) ?? undefined
      // The stored path must also belong to the mode we are switching to. `files` is flattened
      // across every mode, so a path left behind by another platform would otherwise load here and
      // drag the editor back to that platform. An unmatched entry falls through and clears instead.
      const expectedFileMode = fileModeForModeKey(modeKey)

      const clearEditor = () => {
        setEditorDoc(null)
        setSelectedCueId(null)
        setFilename('untitled.json')
        loadCueIntoFlow(null)
        setValidationErrors([])
        setIsDirty(false)
      }

      if (isEffect) {
        const summary = effectFiles.find(
          (f) => f.path === storedPath && f.mode === expectedFileMode,
        )
        if (summary) {
          // Neutral interim state: the read installs document, selection and flow together, so
          // nothing observes the new kind against the outgoing document.
          setSelectedCueId(null)
          loadCueIntoFlow(null)
          void fileIO.selectEffectFile(summary, preferredItemId)
        } else {
          clearEditor()
        }
      } else {
        const summary = files.find((f) => f.path === storedPath && f.mode === expectedFileMode)
        if (summary) {
          setSelectedCueId(null)
          loadCueIntoFlow(null)
          void fileIO.selectFile(summary, preferredItemId, nextKind)
        } else if (editorDoc?.mode === 'cue' && editorDoc.file.mode === cueMode) {
          // No stored file for this kind, so stay in the open file when it carries cues of the
          // kind we are switching to. Resolving here keeps kind and selection in one batch.
          const sync = resolveCueKindSelection('cue', editorDoc, nextKind, null)
          if (sync.action === 'select') {
            setSelectedCueId(sync.cue.id)
            loadCueIntoFlow(sync.cue)
            if (editorDoc.path) {
              setLastFilePathForMode(modeKey, editorDoc.path)
              rememberLastFilePath(editorDoc.path)
            }
          } else {
            clearEditor()
          }
        } else {
          clearEditor()
        }
      }
    },
    [
      editorDoc,
      effectFiles,
      files,
      fileIO,
      loadCueIntoFlow,
      rememberLastFilePath,
      setEditorDoc,
      setFilename,
      setMode,
      setCueKind,
      setSelectedCueId,
      setValidationErrors,
      setIsDirty,
    ],
  )

  useEffect(() => {
    void fileIO.refreshFiles()
    void fileIO.refreshEffectFiles()
    const handler = (payload: {
      yarg: NodeCueFileSummary[]
      audio: NodeCueFileSummary[]
      rb3: NodeCueFileSummary[]
    }) => {
      setFiles([...payload.yarg, ...payload.audio, ...payload.rb3])
    }
    const effectHandler = (payload: { yarg: EffectFileSummary[]; audio: EffectFileSummary[] }) => {
      setEffectFiles([...payload.yarg, ...payload.audio])
    }
    addIpcListener(RENDERER_RECEIVE.NODE_CUES_CHANGED, handler)
    addIpcListener(RENDERER_RECEIVE.EFFECTS_CHANGED, effectHandler)
    return () => {
      removeIpcListener(RENDERER_RECEIVE.NODE_CUES_CHANGED, handler)
      removeIpcListener(RENDERER_RECEIVE.EFFECTS_CHANGED, effectHandler)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional: fileIO methods only
  }, [fileIO.refreshFiles, fileIO.refreshEffectFiles])

  useEffect(() => {
    getNodeCueTypes(mode, cueKind)
      .then((types: string[]) => setAvailableCueTypes(types.filter(isCueTypeSelectable)))
      .catch(() => setAvailableCueTypes([]))
  }, [mode, cueKind])

  useEffect(() => {
    if (!selectedCueId || !editorDoc) return
    const isEffect = editorDoc.mode === 'effect'
    const cueMode = editorDoc.file.mode
    const selectedKind = isEffect
      ? undefined
      : editorDoc.file.cues.find((c) => c.id === selectedCueId)?.kind
    const modeKey = modeKeyFor(cueMode, selectedKind === 'motion' ? 'motion' : 'lighting', isEffect)
    setLastItemIdForMode(modeKey, selectedCueId)
  }, [selectedCueId, editorDoc])

  useEffect(() => {
    if (restoredLastFileRef.current) return

    const modeKey = getLastActiveMode()
    if (!modeKey) {
      restoredLastFileRef.current = true
      return
    }

    const isEffect = modeKey === 'yarg-effect' || modeKey === 'audio-effect'
    const storedPath = getLastFilePathForMode(modeKey)
    if (!storedPath) {
      restoredLastFileRef.current = true
      return
    }

    const preferredItemId = getLastItemIdForMode(modeKey) ?? undefined

    const expectedFileMode = fileModeForModeKey(modeKey)

    if (isEffect) {
      if (effectFiles.length === 0) return
      const summary = effectFiles.find((f) => f.path === storedPath && f.mode === expectedFileMode)
      restoredLastFileRef.current = true
      if (summary) void fileIO.selectEffectFile(summary, preferredItemId)
    } else {
      if (files.length === 0) return
      const summary = files.find((f) => f.path === storedPath && f.mode === expectedFileMode)
      restoredLastFileRef.current = true
      if (summary) void fileIO.selectFile(summary, preferredItemId)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional: one-shot restore
  }, [files, effectFiles, fileIO.selectFile, fileIO.selectEffectFile])

  // A navigation the unsaved-changes prompt holds back drops the startup restore and any read in
  // flight, so neither can replace the unsaved document while the prompt is open.
  const { supersedeReads } = fileIO
  const cancelPendingRestore = useCallback(() => {
    supersedeReads()
    restoredLastFileRef.current = true
  }, [supersedeReads])

  return {
    cancelPendingRestore,
    mode,
    cueKind,
    setCueKind,
    activeMode,
    editorMode,
    files,
    effectFiles,
    groupedFiles,
    groupedEffectFiles,
    editorDoc,
    selectedCueId,
    filename,
    availableCueTypes,
    validationErrors,
    isDirty,
    currentCueDefinition,
    currentEffectDefinition,
    setFilename,
    setSelectedCueId,
    setEditorDoc,
    setIsDirty,
    setValidationErrors,
    handleModeChange,
    handleCreateNewFile: crud.handleCreateNewFile,
    updateGroupMeta: metadata.updateGroupMeta,
    updateCueMetadata: metadata.updateCueMetadata,
    updateEffectMetadata: metadata.updateEffectMetadata,
    handleAddCue: crud.handleAddCue,
    handleAddEffect: crud.handleAddEffect,
    removeCue: crud.removeCue,
    removeEffect: crud.removeEffect,
    selectFile: fileIO.selectFile,
    selectEffectFile: fileIO.selectEffectFile,
    handleSave: fileIO.handleSave,
    handleDelete: fileIO.handleDelete,
    handleImport,
    handleExport: fileIO.handleExport,
    refreshFiles: fileIO.refreshFiles,
    handleReload: fileIO.handleReload,
    revertCurrentFileToDisk: fileIO.revertCurrentFileToDisk,
    existingGroupIdsForNewFileModal,
    existingFilenamesLowerForNewFileModal,
    pendingImport,
    clearPendingImport,
    commitPendingImport,
    existingGroupIdsForImportModal,
    existingFilenamesLowerForImportModal,
  }
}

export { useCueFiles }
