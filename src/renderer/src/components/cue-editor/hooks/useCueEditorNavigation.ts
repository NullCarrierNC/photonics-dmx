import { useCallback, useRef, useState } from 'react'
import type { NodeCueKind } from '../../../../../photonics-dmx/cues/types/nodeCueTypes'
import type { EditorDocument } from '../lib/types'

type CuePlatform = 'yarg' | 'audio' | 'rb3'

/** A navigation, run against the document open when it runs. */
type Navigation = (doc: EditorDocument | null) => void

interface UseCueEditorNavigationArgs {
  mode: CuePlatform
  cueKind: NodeCueKind
  isEffectMode: boolean
  editorDoc: EditorDocument | null
  /** Whether the in-memory document has unsaved edits. */
  isDirty: boolean
  /** Whether the JSON editor is open with unapplied edits. */
  jsonEditorDirty: boolean
  setCueKind(kind: NodeCueKind): void
  handleModeChange(modeKey: string): void
  closeJsonEditor(): void
  /**
   * Reload the current file from disk, dropping in-memory edits. Resolves to the document now
   * open, or null when nothing was reverted.
   */
  revertCurrentFileToDisk(): Promise<{ doc: EditorDocument | null } | null>
  setIsDirty(dirty: boolean): void
  /** Drop the startup file restore and any open in flight. */
  cancelPendingRestore(): void
}

interface CueEditorNavigation {
  handleCuePlatformChange(platform: CuePlatform): void
  handleCueKindChange(kind: NodeCueKind): void
  handleEffectToggle(isEffect: boolean): void
  /**
   * Run `action` now when nothing is unsaved, otherwise park it as the pending navigation so the
   * editor can prompt before losing the edits.
   */
  guardJsonEditorNavigation(action: Navigation): void
  pendingNavigation: Navigation | null
  /** Discard the unsaved edits (reverting to disk) and run the parked navigation. */
  handleDiscardNavigation(): Promise<void>
  /** True while Discard reads the file, which holds both answers to the prompt. */
  discarding: boolean
  cancelPendingNavigation(): void
}

/**
 * Platform and kind navigation for the cue editor, plus the dirty-state guard that stands between
 * a navigation and unsaved work.
 *
 * The platform and kind selections map onto the file-mode keys `useCueFiles` switches on, which is
 * where the rb3 exceptions live: rb3 authors no effects of its own (the Effects toggle moves to the
 * YARG effect platform) and effect mode has no motion side.
 */
export function useCueEditorNavigation({
  mode,
  cueKind,
  isEffectMode,
  editorDoc,
  isDirty,
  jsonEditorDirty,
  setCueKind,
  handleModeChange,
  closeJsonEditor,
  revertCurrentFileToDisk,
  setIsDirty,
  cancelPendingRestore,
}: UseCueEditorNavigationArgs): CueEditorNavigation {
  const [pendingNavigation, setPendingNavigation] = useState<Navigation | null>(null)
  const discardingRef = useRef(false)
  const [discarding, setDiscarding] = useState(false)

  const handleCuePlatformChange = useCallback(
    (p: CuePlatform) => {
      // rb3 has no effects of its own, so it always lands on a cue.
      if (isEffectMode && p !== 'rb3') {
        handleModeChange(p === 'audio' ? 'audio-effect' : 'yarg-effect')
        return
      }
      if (cueKind === 'motion') {
        handleModeChange(
          p === 'yarg' ? 'yarg-motion-cue' : p === 'rb3' ? 'rb3-motion-cue' : 'audio-motion-cue',
        )
      } else {
        handleModeChange(p === 'yarg' ? 'yarg-cue' : p === 'rb3' ? 'rb3-cue' : 'audio-cue')
      }
    },
    [handleModeChange, isEffectMode, cueKind],
  )

  const handleCueKindChange = useCallback(
    (k: NodeCueKind) => {
      // The kind toggle is hidden in effect mode, which has no motion side.
      if (isEffectMode) return
      setCueKind(k)
      if (k === 'motion') {
        handleModeChange(
          mode === 'yarg'
            ? 'yarg-motion-cue'
            : mode === 'rb3'
              ? 'rb3-motion-cue'
              : 'audio-motion-cue',
        )
      } else {
        handleModeChange(mode === 'yarg' ? 'yarg-cue' : mode === 'rb3' ? 'rb3-cue' : 'audio-cue')
      }
    },
    [handleModeChange, isEffectMode, mode, setCueKind],
  )

  const handleEffectToggle = useCallback(
    (isEffect: boolean) => {
      // There is no rb3 effect mode: rb3 cues reference YARG effects, so from rb3 the Effects
      // toggle switches to the YARG effect platform (where those effects are authored).
      if (isEffect) {
        setCueKind('lighting')
        const effectKey = mode === 'audio' ? 'audio-effect' : 'yarg-effect'
        handleModeChange(effectKey)
      } else {
        const cueKey = mode === 'audio' ? 'audio-cue' : 'yarg-cue'
        handleModeChange(cueKey)
      }
    },
    [handleModeChange, mode, setCueKind],
  )

  const guardJsonEditorNavigation = useCallback(
    (action: Navigation) => {
      if (jsonEditorDirty || isDirty) {
        // The user has chosen where to go, so the startup restore must not land first.
        cancelPendingRestore()
        setPendingNavigation(() => action)
      } else {
        closeJsonEditor()
        action(editorDoc)
      }
    },
    [jsonEditorDirty, isDirty, closeJsonEditor, editorDoc, cancelPendingRestore],
  )

  const handleDiscardNavigation = useCallback(async () => {
    if (!pendingNavigation || discardingRef.current) return
    // Edits live in the in-memory editorDoc (Add Cue / JSON Apply / metadata), so discarding them
    // means reverting to the on-disk copy before the navigation runs against it. A failed revert
    // keeps the edits and the prompt, so Cancel then drops the navigation.
    discardingRef.current = true
    setDiscarding(true)
    const reverted = await revertCurrentFileToDisk().finally(() => {
      discardingRef.current = false
      setDiscarding(false)
    })
    if (!reverted) return
    setPendingNavigation(null)
    pendingNavigation(reverted.doc)
    closeJsonEditor()
    setIsDirty(false)
  }, [pendingNavigation, revertCurrentFileToDisk, closeJsonEditor, setIsDirty])

  const cancelPendingNavigation = useCallback(() => {
    if (discardingRef.current) return
    setPendingNavigation(null)
  }, [])

  return {
    handleCuePlatformChange,
    handleCueKindChange,
    handleEffectToggle,
    guardJsonEditorNavigation,
    pendingNavigation,
    handleDiscardNavigation,
    discarding,
    cancelPendingNavigation,
  }
}
