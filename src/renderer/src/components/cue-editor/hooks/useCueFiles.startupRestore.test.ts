/** @jest-environment jsdom */
import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, renderHook, waitFor } from '@testing-library/react'
import { resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import { resetIpcListenerStub } from '@renderer/tests/helpers/ipcListenerStub'
import { effect, effectFileOf, effectSummary } from '@renderer/tests/helpers/cueEditorFiles'
import * as ipcApi from '../../../ipcApi'
import { setLastActiveMode, setLastFilePathForMode } from './useLastCueFilePath'
import type { EditorDocument } from '../lib/types'
import { useCueFiles } from './useCueFiles'
import { useCueEditorNavigation } from './useCueEditorNavigation'

jest.mock(
  '../../../ipcApi',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcApiMock')>(
      '@renderer/tests/helpers/ipcApiMock',
    ).ipcApiMock,
)

jest.mock(
  '../../../utils/ipcHelpers',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcListenerStub')>(
      '@renderer/tests/helpers/ipcListenerStub',
    ).ipcListenerStub,
)

const STORED_PATH = '/fx/yarg/core.json'

const UNSAVED_DOC: EditorDocument = {
  mode: 'effect',
  path: null,
  file: effectFileOf(effect('fx-new', 'New sweep')),
}

/** The cue editor's file state and navigation, wired together as the editor page wires them. */
function useEditor() {
  const files = useCueFiles({
    loadCueIntoFlow: () => undefined,
    getUpdatedDocument: () => null,
    onError: () => undefined,
    onSaveSuccess: () => undefined,
  })
  const navigation = useCueEditorNavigation({
    mode: files.mode,
    cueKind: files.cueKind,
    isEffectMode: files.editorMode === 'effect',
    editorDoc: files.editorDoc,
    isDirty: files.isDirty,
    jsonEditorDirty: false,
    setCueKind: files.setCueKind,
    handleModeChange: files.handleModeChange,
    closeJsonEditor: () => undefined,
    revertCurrentFileToDisk: files.revertCurrentFileToDisk,
    setIsDirty: files.setIsDirty,
    cancelPendingRestore: files.cancelPendingRestore,
  })
  return { files, navigation }
}

let answerEffectLists: () => void = () => undefined

beforeEach(() => {
  resetIpcApiMock()
  resetIpcListenerStub()
  window.localStorage.clear()
  setLastActiveMode('yarg-effect')
  setLastFilePathForMode('yarg-effect', STORED_PATH)
  const lists = { yarg: [effectSummary({ mode: 'yarg', groupId: 'core', path: STORED_PATH })] }
  jest.mocked(ipcApi.listEffectFiles).mockImplementation(
    () =>
      new Promise((resolve) => {
        answerEffectLists = () => resolve({ ...lists, audio: [] })
      }),
  )
  jest.mocked(ipcApi.readEffectFile).mockResolvedValue(effectFileOf(effect('fx-core', 'Core')))
})

describe('the cue editor startup restore', () => {
  it('leaves an unsaved document alone once a navigation waits on the discard prompt', async () => {
    const { result } = renderHook(() => useEditor())
    act(() => {
      result.current.files.setEditorDoc(UNSAVED_DOC)
      result.current.files.setIsDirty(true)
    })
    act(() =>
      result.current.navigation.guardJsonEditorNavigation(() =>
        result.current.navigation.handleCuePlatformChange('audio'),
      ),
    )
    expect(result.current.navigation.pendingNavigation).not.toBeNull()

    await act(async () => answerEffectLists())
    await waitFor(() => expect(result.current.files.effectFiles).toHaveLength(1))
    await act(async () => {})

    expect(result.current.files.editorDoc).toBe(UNSAVED_DOC)
    expect(result.current.files.isDirty).toBe(true)
  })

  it('opens the stored file when nothing is unsaved', async () => {
    const { result } = renderHook(() => useEditor())

    await act(async () => answerEffectLists())

    await waitFor(() => expect(result.current.files.editorDoc?.path).toBe(STORED_PATH))
  })
})
