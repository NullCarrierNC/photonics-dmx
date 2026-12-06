import { useEffect, useState } from 'react'
import { useSetAtom } from 'jotai'
import type { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { toggleBlackoutAtom } from '../state/masterOutput'
import { isEscapeClaimed } from '../utils/escClaims'
import { isTypingTarget } from '../utils/isTypingTarget'
import { getPrefs } from '../ipcApi'
import { onPush, useMainState } from './useMainState'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import {
  DEFAULT_BLACKOUT_SHORTCUT_KEY,
  DEFAULT_BLACKOUT_SHORTCUT_SCOPE,
  isBlackoutKeyPress,
  type BlackoutShortcutBinding,
} from '../../../shared/blackoutShortcut'
import { createLogger } from '../../../shared/logger'

const log = createLogger('useBlackoutShortcut')

/**
 * Whether a CodeMirror editor has something for Escape to close. The JSON editor binds Escape to
 * collapsing the selection, so that is a selection that is not empty or more than one selection
 * range. Its lint tooltips close when the pointer leaves them and no key closes them, so an editor
 * showing one has nothing for Escape to do.
 */
function editorUsesEscape(state: EditorState): boolean {
  const { selection } = state
  return selection.ranges.length > 1 || !selection.main.empty
}

/**
 * Whether a key landed somewhere that uses Escape itself: a CodeMirror editor with a selection
 * for Escape to collapse, or a modal dialog that closes on it. An editor with a bare cursor leaves
 * Escape alone, as a plain text field does, lint tooltip or not.
 */
function isInsideEscapeOwner(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  const editor = target.closest<HTMLElement>('.cm-editor')
  const view = editor && EditorView.findFromDOM(editor)
  if (view && editorUsesEscape(view.state)) return true
  return target.closest('[aria-modal="true"]')?.hasAttribute('data-escape-closes') === true
}

/**
 * Reads the blackout shortcut preferences for this window.
 *
 * Read over IPC rather than from `lightingPrefsAtom`, because only the main window fills that atom
 * and the shortcut has to work in the cue editor and audio preview windows too. Held as one pair so
 * a change to either half rebinds once.
 */
function useBlackoutShortcutBinding(): BlackoutShortcutBinding {
  const [binding, setBinding] = useState<BlackoutShortcutBinding>({
    key: DEFAULT_BLACKOUT_SHORTCUT_KEY,
    scope: DEFAULT_BLACKOUT_SHORTCUT_SCOPE,
  })

  useMainState({
    read: getPrefs,
    apply: (prefs) =>
      setBinding({
        key: prefs.blackoutShortcutKey ?? DEFAULT_BLACKOUT_SHORTCUT_KEY,
        scope: prefs.blackoutShortcutScope ?? DEFAULT_BLACKOUT_SHORTCUT_SCOPE,
      }),
    failed: (err) => log.error('Failed to read the blackout shortcut preferences', err),
    pushes: [onPush(RENDERER_RECEIVE.BLACKOUT_SHORTCUT_CHANGED, setBinding)],
  })

  return binding
}

/**
 * Binds a key to the master blackout across the whole window.
 *
 * Listens in the capture phase on `window`, which is the only position that runs before React's
 * delegated handlers at the root container. That is what lets it suppress React Flow's node
 * deselect, so one press means one thing. The cost is that it also outruns every other consumer of
 * the key, which is what the stand-asides below are for.
 *
 * Three of those stand-asides are specific to one key or the other, because the keys are not alike.
 * A text field takes a typed backtick but has no use for Escape. A code editor takes a backtick,
 * and Escape while it has a selection to collapse. A dialog and a drag in flight want Escape and
 * have no interest in a backtick.
 *
 * `system-wide` behaves identically here. Its extra reach is an OS-level hook held by the main
 * process only while no Photonics window has focus, so whenever this listener could run at all, it
 * is the one that should.
 */
export function useBlackoutShortcut(): void {
  const { key, scope } = useBlackoutShortcutBinding()
  const toggleBlackout = useSetAtom(toggleBlackoutAtom)
  const enabled = scope !== 'disabled'

  useEffect(() => {
    if (!enabled) {
      return
    }

    const onKeyDown = (event: KeyboardEvent): void => {
      const press = {
        code: event.code,
        key: event.key,
        ctrl: event.ctrlKey,
        alt: event.altKey,
        meta: event.metaKey,
      }
      if (!isBlackoutKeyPress(press, key)) return
      // Held keys auto-repeat around 30 times a second, and every repeat would be a write and a
      // full DMX re-publish, strobing the rig off the panic key.
      if (event.repeat) return
      // A composition in progress is the user's text, not a blackout. This matters most for the
      // backquote, which is a dead key for grave accents on several layouts.
      if (event.isComposing) return
      // A typed key leaves the field alone. A plain text field does nothing with Escape, so Escape
      // keeps working with the focus in one, which is where an operator's hands often are.
      if (key === 'backquote' && isTypingTarget(event.target)) return
      // Escape pressed in a CodeMirror editor goes to the editor while it has a selection or
      // several cursors to collapse, and inside a dialog that closes on it closes that dialog.
      // Pressed anywhere else it blacks out: on the page body, in an idle editor, in a text field,
      // in a form that keeps its typed input, and in a dialog that holds live output, such as
      // calibration. A dialog has no use for a backquote, so it does not get to swallow it.
      if (key === 'escape' && isInsideEscapeOwner(event.target)) return
      // A drag in flight keeps Escape, so it can cancel rather than commit. With any other key
      // bound, Escape still reaches the drag and blackout stays available mid-rearrangement.
      if (key === 'escape' && isEscapeClaimed()) return

      // Stopping here keeps the press from the accessory keys, which listen one step later.
      event.preventDefault()
      event.stopPropagation()
      toggleBlackout()
    }

    window.addEventListener('keydown', onKeyDown, { capture: true })
    return () => {
      window.removeEventListener('keydown', onKeyDown, { capture: true })
    }
  }, [enabled, key, toggleBlackout])
}
