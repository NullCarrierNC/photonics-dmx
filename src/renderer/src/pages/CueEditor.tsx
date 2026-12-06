import React, { useCallback, useMemo, useRef, useState, useEffect } from 'react'
import ConfirmModal from '../components/ConfirmModal'
import type { Layout } from 'react-resizable-panels'
import 'reactflow/dist/style.css'
import CueEditorToolbar from '../components/cue-editor/components/CueEditorToolbar'
import CueEditorWorkspace from '../components/cue-editor/components/CueEditorWorkspace'
import ActionNodeComponent from '../components/cue-editor/components/flow/ActionNode'
import EventNodeComponent from '../components/cue-editor/components/flow/EventNode'
import LogicNodeComponent from '../components/cue-editor/components/flow/LogicNode'
import EventRaiserNodeComponent from '../components/cue-editor/components/flow/EventRaiserNode'
import EventListenerNodeComponent from '../components/cue-editor/components/flow/EventListenerNode'
import EffectRaiserNodeComponent from '../components/cue-editor/components/flow/EffectRaiserNode'
import EffectListenerNodeComponent from '../components/cue-editor/components/flow/EffectListenerNode'
import NotesNodeComponent from '../components/cue-editor/components/flow/NotesNode'
import NewFileModal from '../components/cue-editor/components/NewFileModal'
import ImportCueFileModal from '../components/cue-editor/components/ImportCueFileModal'
import { useToast } from '../hooks/useToast'
import { useUnloadGuard } from '../hooks/useUnloadGuard'
import { createLogger } from '../../../shared/logger'
import { useCueFiles } from '../components/cue-editor/hooks/useCueFiles'
import { useCueFlow } from '../components/cue-editor/hooks/useCueFlow'
import { useActiveNodes } from '../components/cue-editor/hooks/useActiveNodes'
import { useErrorNodes } from '../components/cue-editor/hooks/useErrorNodes'
import { useLevelModeWarnings } from '../components/cue-editor/hooks/useLevelModeWarnings'
import { useStrobeGroupWarnings } from '../components/cue-editor/hooks/useStrobeGroupWarnings'
import { useStopEffectWarnings } from '../components/cue-editor/hooks/useStopEffectWarnings'
import { useEffectDefinitions } from '../components/cue-editor/hooks/useEffectDefinitions'
import { useCueEditorNavigation } from '../components/cue-editor/hooks/useCueEditorNavigation'
import { useCueRegistryPanel } from '../components/cue-editor/hooks/useCueRegistryPanel'
import { useCueJsonEditor } from '../components/cue-editor/hooks/useCueJsonEditor'
import type { EditorDocument } from '../components/cue-editor/lib/types'
import type {
  YargEffectDefinition,
  AudioEffectDefinition,
  NetNodeCueDefinition,
  AudioNodeCueDefinition,
} from '../../../photonics-dmx/cues/types/nodeCueTypes'
import { showItemInFolder } from '../ipcApi'
import {
  DEFAULT_SIDEBAR_LAYOUT,
  getStoredSidebarLayout,
} from '../components/cue-editor/lib/sidebarLayout'

const log = createLogger('CueEditor')

type EditorCueOrEffect =
  | NetNodeCueDefinition
  | AudioNodeCueDefinition
  | YargEffectDefinition
  | AudioEffectDefinition
  | null

const CueEditor: React.FC = () => {
  const [sidebarLayout] = useState<Layout>(
    () => getStoredSidebarLayout() ?? { ...DEFAULT_SIDEBAR_LAYOUT },
  )
  const [showNewFileModal, setShowNewFileModal] = useState(false)
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  // Save and Delete hold each other until main answers, so a save cannot write a file back
  // behind its delete.
  const [writingFile, setWritingFile] = useState(false)
  const holdWhileWriting = (write: () => Promise<unknown>): void => {
    if (writingFile) return
    setWritingFile(true)
    void write().finally(() => setWritingFile(false))
  }
  const { showToast } = useToast()
  const loadCueIntoFlowRef = useRef<(cue: EditorCueOrEffect) => void>(() => {})
  const getUpdatedDocumentRef = useRef<() => EditorDocument | null>(() => null)
  const flowWrapperRef = useRef<HTMLDivElement | null>(null)

  const loadCueIntoFlowProxy = useCallback(
    (cue: EditorCueOrEffect) => loadCueIntoFlowRef.current(cue),
    [],
  )
  const getUpdatedDocumentProxy = useCallback(() => getUpdatedDocumentRef.current(), [])

  const {
    mode,
    cueKind,
    setCueKind,
    activeMode,
    editorMode,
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
    setSelectedCueId,
    setEditorDoc,
    setIsDirty,
    handleModeChange,
    handleCreateNewFile,
    existingGroupIdsForNewFileModal,
    existingFilenamesLowerForNewFileModal,
    updateGroupMeta,
    updateCueMetadata,
    updateEffectMetadata,
    handleAddCue,
    handleAddEffect,
    removeCue,
    removeEffect,
    selectFile,
    selectEffectFile,
    handleSave,
    handleDelete,
    handleImport,
    handleExport,
    handleReload,
    revertCurrentFileToDisk,
    cancelPendingRestore,
    pendingImport,
    clearPendingImport,
    commitPendingImport,
    existingGroupIdsForImportModal,
    existingFilenamesLowerForImportModal,
  } = useCueFiles({
    loadCueIntoFlow: loadCueIntoFlowProxy,
    getUpdatedDocument: getUpdatedDocumentProxy,
    onSaveSuccess: (message) => showToast(message, 'success'),
    onError: (message) => showToast(message, 'error'),
  })

  const isEffectMode = editorMode === 'effect'

  const loadedEffectDefinitions = useEffectDefinitions(
    editorDoc,
    selectedCueId,
    mode,
    groupedEffectFiles,
  )

  const flow = useCueFlow({
    activeMode,
    cueKind: editorMode === 'cue' ? cueKind : 'lighting',
    editorMode,
    setIsDirty,
    flowWrapperRef,
    effectDefinitions: loadedEffectDefinitions,
  })
  const { nodes, setNodes, edges, loadCueIntoFlow, reactFlowInstance } = flow

  useEffect(() => {
    loadCueIntoFlowRef.current = loadCueIntoFlow
  }, [loadCueIntoFlow])

  const json = useCueJsonEditor({
    editorDoc,
    selectedCueId,
    currentCueDefinition,
    currentEffectDefinition: currentEffectDefinition as
      | YargEffectDefinition
      | AudioEffectDefinition
      | null,
    nodes,
    edges,
    reactFlowInstance,
    setNodes,
    setEditorDoc,
    setSelectedCueId,
    setCueKind,
    setIsDirty,
    loadCueIntoFlow,
  })
  const { showJsonEditor, jsonEditorDirty, closeJsonEditor, getUpdatedDocument } = json
  useUnloadGuard(isDirty || (showJsonEditor && jsonEditorDirty))

  useEffect(() => {
    getUpdatedDocumentRef.current = getUpdatedDocument
  }, [getUpdatedDocument])

  const {
    handleCuePlatformChange,
    handleCueKindChange,
    handleEffectToggle,
    guardJsonEditorNavigation,
    pendingNavigation,
    handleDiscardNavigation,
    discarding,
    cancelPendingNavigation,
  } = useCueEditorNavigation({
    mode,
    cueKind,
    isEffectMode,
    editorDoc,
    isDirty,
    jsonEditorDirty: showJsonEditor && jsonEditorDirty,
    setCueKind,
    handleModeChange,
    closeJsonEditor,
    revertCurrentFileToDisk,
    setIsDirty,
    cancelPendingRestore,
  })

  const currentGraphId =
    editorDoc?.mode === 'effect'
      ? (currentEffectDefinition as { id?: string } | null)?.id ?? null
      : editorDoc && selectedCueId
        ? `${editorDoc.file.group.id}:${selectedCueId}`
        : selectedCueId ?? null
  const activeNodeIds = useActiveNodes(currentGraphId)
  const errorNodeIds = useErrorNodes(currentGraphId)
  const levelModeWarnings = useLevelModeWarnings(nodes, edges)
  const strobeGroupWarnings = useStrobeGroupWarnings(nodes, currentCueDefinition)
  const stopEffectWarnings = useStopEffectWarnings(nodes, currentCueDefinition)
  const warningNodeIds = useMemo(
    () =>
      new Set([
        ...levelModeWarnings.warningNodeIds,
        ...strobeGroupWarnings.warningNodeIds,
        ...stopEffectWarnings.warningNodeIds,
      ]),
    [levelModeWarnings, strobeGroupWarnings, stopEffectWarnings],
  )
  const warningMessages = useMemo(
    () => [
      ...levelModeWarnings.warningMessages,
      ...strobeGroupWarnings.warningMessages,
      ...stopEffectWarnings.warningMessages,
    ],
    [levelModeWarnings, strobeGroupWarnings, stopEffectWarnings],
  )

  const usedCueTypes = useMemo((): Set<string> => {
    if (!editorDoc || editorDoc.mode !== 'cue' || cueKind !== 'lighting') return new Set()
    const cueFile = editorDoc.file
    return new Set(
      cueFile.cues
        .filter((cue) => cue.id !== selectedCueId && cue.kind === 'lighting')
        .map((cue) =>
          // rb3 is YARG-shaped (keyed by cueType); only audio cues are keyed by cueTypeId.
          cueFile.mode === 'audio'
            ? (cue as AudioNodeCueDefinition & { kind: 'lighting' }).cueTypeId
            : (cue as NetNodeCueDefinition & { kind: 'lighting' }).cueType,
        )
        .filter(Boolean),
    )
  }, [editorDoc, selectedCueId, cueKind])

  const nodeTypes = useMemo(
    () => ({
      'event': EventNodeComponent,
      'action': ActionNodeComponent,
      'logic': LogicNodeComponent,
      'event-raiser': EventRaiserNodeComponent,
      'event-listener': EventListenerNodeComponent,
      'effect-raiser': EffectRaiserNodeComponent,
      'effect-listener': EffectListenerNodeComponent,
      'notes': NotesNodeComponent,
    }),
    [],
  )

  const registry = useCueRegistryPanel({
    editorDoc,
    selectedCueId,
    activeMode,
    nodes,
    currentEffectDefinition: currentEffectDefinition as
      | YargEffectDefinition
      | AudioEffectDefinition
      | null,
    loadedEffectDefinitions,
    updateGroupMeta,
    updateCueMetadata,
    updateEffectMetadata,
  })

  const fileList =
    mode === 'rb3' ? groupedFiles.rb3 : mode === 'audio' ? groupedFiles.audio : groupedFiles.yarg
  // rb3 has no effect files of its own; only audio differs from the yarg effect bucket.
  const effectFiles = mode === 'audio' ? groupedEffectFiles.audio : groupedEffectFiles.yarg
  // The loader lists a file as shipped when the build seeds it again at its name.
  const listedFiles: ReadonlyArray<{ path: string; bundled?: boolean }> =
    editorDoc?.mode === 'effect' ? effectFiles : fileList
  const openFileShipped = listedFiles.some((f) => f.path === editorDoc?.path && f.bundled === true)

  const hasFile = !!editorDoc?.path

  const newFileLabel = isEffectMode ? 'New Effect File' : 'New Cue File'
  const importLabel = isEffectMode ? 'Import Effect' : 'Import Cue File'
  const exportLabel = isEffectMode ? 'Export Effect' : 'Export Cue File'
  const deleteLabel = isEffectMode ? 'Delete Effect File' : 'Delete Cue File'

  return (
    <div className="p-4 space-y-4 text-sm h-full flex flex-col">
      <CueEditorToolbar
        cuePlatform={mode}
        cueKind={cueKind}
        isEffectMode={isEffectMode}
        onCuePlatformChange={(p) => guardJsonEditorNavigation(() => handleCuePlatformChange(p))}
        onCueKindChange={(k) => guardJsonEditorNavigation(() => handleCueKindChange(k))}
        onEffectToggle={(e) => guardJsonEditorNavigation(() => handleEffectToggle(e))}
        onNewFile={() => guardJsonEditorNavigation(() => setShowNewFileModal(true))}
        onSave={() => holdWhileWriting(handleSave)}
        onImport={() => guardJsonEditorNavigation(() => void handleImport())}
        onExport={() => void handleExport()}
        onDelete={() => setShowDeleteConfirm(true)}
        canSave={!!(editorDoc?.mode === 'effect' ? currentEffectDefinition : currentCueDefinition)}
        hasFile={hasFile}
        writing={writingFile}
        newFileLabel={newFileLabel}
        importLabel={importLabel}
        exportLabel={exportLabel}
        deleteLabel={deleteLabel}
      />
      <CueEditorWorkspace
        sidebarLayout={sidebarLayout}
        files={{
          mode,
          cueKind,
          isEffectMode,
          editorMode,
          activeMode,
          editorDoc,
          selectedCueId,
          filename,
          fileList,
          effectFiles,
          availableCueTypes,
          usedCueTypes,
          validationErrors,
          currentCueDefinition,
          currentEffectDefinition,
          hasFile,
          selectFile: (file) => void selectFile(file),
          selectEffectFile: (file) => void selectEffectFile(file),
          handleReload: () => void handleReload(),
          handleAddCue,
          handleAddEffect,
          removeCue,
          removeEffect,
          setSelectedCueId,
          updateGroupMeta,
          updateCueMetadata,
          updateEffectMetadata,
        }}
        flow={flow}
        registry={registry}
        json={json}
        nodeTypes={nodeTypes}
        flowWrapperRef={flowWrapperRef}
        activeNodeIds={activeNodeIds}
        errorNodeIds={errorNodeIds}
        warningNodeIds={warningNodeIds}
        warningMessages={warningMessages}
        guardJsonEditorNavigation={guardJsonEditorNavigation}
      />
      <div className="text-xs text-gray-500 flex justify-between">
        {editorDoc?.path ? (
          <button
            className="hover:text-blue-600 hover:underline text-left"
            onClick={() => {
              if (editorDoc?.path) {
                showItemInFolder(editorDoc.path).catch((error) =>
                  log.error('Failed to reveal the file:', error),
                )
              }
            }}
            title="Click to reveal in file explorer">
            {editorDoc.path}
          </button>
        ) : (
          <span>Unsaved file</span>
        )}
        <span>{isDirty ? 'Unsaved changes' : 'All changes saved'}</span>
      </div>

      <ConfirmModal
        isOpen={showDeleteConfirm}
        title={`${deleteLabel}?`}
        message={
          openFileShipped ? (
            <>
              This will delete all items in the <span className="font-medium">{filename}</span>{' '}
              file. It ships with Photonics and comes back on restart.
            </>
          ) : (
            <>
              This will permanently delete all items in the{' '}
              <span className="font-medium">{filename}</span> file. This cannot be undone.
            </>
          )
        }
        confirmLabel="Delete"
        danger
        onConfirm={() => {
          setShowDeleteConfirm(false)
          holdWhileWriting(handleDelete)
        }}
        onCancel={() => setShowDeleteConfirm(false)}
      />

      {showNewFileModal && (
        <NewFileModal
          isOpen
          isEffectMode={isEffectMode}
          mode={mode}
          existingGroupIds={existingGroupIdsForNewFileModal}
          existingFilenamesLower={existingFilenamesLowerForNewFileModal}
          onCancel={() => setShowNewFileModal(false)}
          onSave={(metadata) => {
            void handleCreateNewFile(metadata)
            setShowNewFileModal(false)
          }}
        />
      )}

      {pendingImport !== null && (
        <ImportCueFileModal
          key={`${pendingImport.kind}-${pendingImport.sourceBasename}`}
          isOpen
          isEffectMode={pendingImport.kind === 'effect'}
          mode={pendingImport.saveMode}
          sourceBasename={pendingImport.sourceBasename}
          defaultGroupId={pendingImport.suggestedGroupId}
          existingGroupIds={existingGroupIdsForImportModal}
          existingFilenamesLower={existingFilenamesLowerForImportModal}
          onCancel={clearPendingImport}
          onSave={commitPendingImport}
        />
      )}

      <ConfirmModal
        isOpen={!!pendingNavigation}
        title="Unsaved changes"
        message="You have unsaved changes. Discard them?"
        confirmLabel="Discard"
        danger
        busy={discarding}
        onConfirm={() => void handleDiscardNavigation()}
        onCancel={cancelPendingNavigation}
      />
    </div>
  )
}

export default CueEditor
