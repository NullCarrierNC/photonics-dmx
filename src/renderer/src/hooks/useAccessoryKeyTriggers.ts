import { useEffect, useRef } from 'react'
import { useAtomValue } from 'jotai'
import { accessoriesAtom } from '../state/accessories'
import { sendAccessoryKeyEdge } from '../ipcApi'
import { isTypingTarget } from '../utils/isTypingTarget'
import {
  isFunctionKeyOrChord,
  type AccessoryKeyBinding,
  type DmxAccessory,
} from '../../../photonics-dmx/types/accessories'
import { createLogger } from '../../../shared/logger'

const log = createLogger('useAccessoryKeyTriggers')

/** A chord matches only with exactly its own modifiers held. */
function matchesBinding(event: KeyboardEvent, binding: AccessoryKeyBinding): boolean {
  return (
    event.code === binding.code &&
    event.ctrlKey === binding.ctrl &&
    event.altKey === binding.alt &&
    event.shiftKey === binding.shift &&
    event.metaKey === binding.meta
  )
}

/** Where a key is being recorded for a binding, which no trigger fires from. */
function isRecordingTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('[data-key-recorder]') !== null
}

type KeyTrigger = { id: string; trigger: number; binding: AccessoryKeyBinding }
type Pressed = { id: string; trigger: number; binding: AccessoryKeyBinding; code: string }

function send(pressed: Pressed, edge: 'down' | 'up'): void {
  sendAccessoryKeyEdge(pressed.id, pressed.trigger, pressed.binding, edge).catch((error: unknown) =>
    log.error('Failed to send an accessory key:', error),
  )
}

/** Each enabled triggered accessory's key triggers, with their index in its triggers. */
function keyTriggers(accessories: readonly DmxAccessory[]): KeyTrigger[] {
  return accessories
    .filter((accessory) => accessory.enabled)
    .flatMap((accessory) =>
      (accessory.type === 'triggered' ? accessory.triggers : []).flatMap((trigger, index) =>
        trigger.type === 'key'
          ? [{ id: accessory.id, trigger: index, binding: trigger.binding }]
          : [],
      ),
    )
}

/**
 * Fires DMX accessory key triggers from this window. Both scopes are handled here while a Photonics
 * window has focus, and main's OS hook takes the system-wide ones only while none does.
 *
 * Listens in the capture phase on `document`, one step after the blackout key's listener on
 * `window`, so a press the blackout key claims stops there and never fires an accessory.
 *
 * A key people type stands aside while the focus is in a field, as the blackout backtick does. A
 * chord or a function key does not. Releasing the key, or the window losing focus, ends a held one.
 * A held key stays held across a list change, and main ends the burst of an accessory that changed.
 */
export function useAccessoryKeyTriggers(): void {
  const accessories = useAtomValue(accessoriesAtom)
  const triggers = useRef<KeyTrigger[]>([])

  useEffect(() => {
    triggers.current = keyTriggers(accessories)
  }, [accessories])

  useEffect(() => {
    const held: Pressed[] = []

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.repeat || event.isComposing || isRecordingTarget(event.target)) return
      for (const { id, trigger, binding } of triggers.current) {
        if (!matchesBinding(event, binding)) continue
        if (!isFunctionKeyOrChord(binding) && isTypingTarget(event.target)) continue
        event.preventDefault()
        const pressed = { id, trigger, binding, code: event.code }
        held.push(pressed)
        send(pressed, 'down')
      }
    }

    const release = (code: string | null): void => {
      for (let i = held.length - 1; i >= 0; i--) {
        if (code !== null && held[i].code !== code) continue
        send(held[i], 'up')
        held.splice(i, 1)
      }
    }
    const onKeyUp = (event: KeyboardEvent): void => release(event.code)
    const onBlur = (): void => release(null)

    document.addEventListener('keydown', onKeyDown, { capture: true })
    document.addEventListener('keyup', onKeyUp, { capture: true })
    window.addEventListener('blur', onBlur)
    return () => {
      document.removeEventListener('keydown', onKeyDown, { capture: true })
      document.removeEventListener('keyup', onKeyUp, { capture: true })
      window.removeEventListener('blur', onBlur)
      release(null)
    }
  }, [])
}
