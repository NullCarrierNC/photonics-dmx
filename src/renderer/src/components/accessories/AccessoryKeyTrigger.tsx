import React, { useState } from 'react'
import { useAtomValue } from 'jotai'
import { lightingPrefsAtom } from '../../atoms'
import { FIELD_CLASS } from '../controls/fieldClasses'
import {
  accessoryKeyRefusal,
  isFunctionKeyOrChord,
  isSystemWideKeyBinding,
  type AccessoryKeyBinding,
  type AccessoryKeyMode,
  type AccessoryKeyScope,
} from '../../../../photonics-dmx/types/accessories'
import { keyBindingLabel } from './accessoryDisplay'
import { blackoutShortcutOf } from '../../../../shared/blackoutShortcut'

type KeyTrigger = {
  type: 'key'
  binding: AccessoryKeyBinding
  mode: AccessoryKeyMode
  scope: AccessoryKeyScope
}

const MODIFIER_CODES = new Set([
  'ControlLeft',
  'ControlRight',
  'ShiftLeft',
  'ShiftRight',
  'AltLeft',
  'AltRight',
  'MetaLeft',
  'MetaRight',
  'CapsLock',
])

interface AccessoryKeyTriggerProps {
  trigger: KeyTrigger
  onChange: (trigger: KeyTrigger) => void
}

/** Records a key for an accessory, with how it fires and how far it reaches. */
export function AccessoryKeyTrigger({
  trigger,
  onChange,
}: AccessoryKeyTriggerProps): React.JSX.Element {
  const [recording, setRecording] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const blackout = blackoutShortcutOf(useAtomValue(lightingPrefsAtom))
  const systemWideAllowed = isSystemWideKeyBinding(trigger.binding)
  // The window's blackout listener takes a bare backtick before the recorder sees it.
  const backtickIsBlackout = blackout.key === 'backquote' && blackout.scope !== 'disabled'

  const record = (event: React.KeyboardEvent<HTMLButtonElement>): void => {
    if (!recording) return
    event.preventDefault()
    event.stopPropagation()
    if (MODIFIER_CODES.has(event.code)) return
    if (event.code === 'Escape') {
      setRecording(false)
      return
    }
    const binding: AccessoryKeyBinding = {
      code: event.code,
      ctrl: event.ctrlKey,
      alt: event.altKey,
      shift: event.shiftKey,
      meta: event.metaKey,
    }
    const reason = accessoryKeyRefusal(binding, blackout, event.key)
    setProblem(reason)
    if (reason !== null) return
    setRecording(false)
    // A key the OS hook may not take falls back to the focused scope.
    const scope = isSystemWideKeyBinding(binding) ? trigger.scope : 'focused'
    onChange({ ...trigger, binding, scope })
  }

  return (
    <div className="mt-2 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-key-recorder=""
          onClick={() => {
            setProblem(null)
            setRecording(true)
          }}
          onKeyDown={record}
          onBlur={() => setRecording(false)}
          className={`${FIELD_CLASS} min-w-32 text-left`}>
          {recording ? 'Press a key...' : keyBindingLabel(trigger.binding)}
        </button>
        <select
          aria-label="Key mode"
          value={trigger.mode}
          onChange={(event) =>
            onChange({
              ...trigger,
              mode: event.target.value === 'while-held' ? 'while-held' : 'one-shot',
            })
          }
          className={FIELD_CLASS}>
          <option value="one-shot">One shot</option>
          <option value="while-held" disabled={trigger.scope === 'system-wide'}>
            While held
          </option>
        </select>
        <select
          aria-label="Key scope"
          value={trigger.scope}
          onChange={(event) =>
            onChange({
              ...trigger,
              scope: event.target.value === 'system-wide' ? 'system-wide' : 'focused',
            })
          }
          className={FIELD_CLASS}>
          <option value="focused">Photonics in focus</option>
          <option
            value="system-wide"
            disabled={!systemWideAllowed || trigger.mode === 'while-held'}>
            System wide
          </option>
        </select>
      </div>
      {recording && backtickIsBlackout && (
        <p className="text-xs text-gray-500 dark:text-gray-400">
          The backtick is the blackout key, so pressing it here toggles blackout.
        </p>
      )}
      {problem && (
        <p role="alert" className="text-xs text-red-600 dark:text-red-400">
          {problem}
        </p>
      )}
      {!systemWideAllowed && (
        <p className="text-xs text-gray-500 dark:text-gray-400">
          {isFunctionKeyOrChord(trigger.binding)
            ? `System wide cannot take ${keyBindingLabel(trigger.binding)}, so it fires only while Photonics is in focus.`
            : 'System wide needs a function key or a Ctrl, Alt or Meta chord.'}
        </p>
      )}
      {trigger.scope === 'system-wide' && (
        <p className="text-xs text-amber-700 dark:text-amber-400">
          NOTE: this takes {keyBindingLabel(trigger.binding)} away from every other application, the
          game included, while Photonics runs in the background.
        </p>
      )}
    </div>
  )
}
