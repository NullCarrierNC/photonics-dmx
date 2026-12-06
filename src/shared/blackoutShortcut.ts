/**
 * The keyboard shortcut for the master blackout: which key, and how far it reaches.
 *
 * `focused` binds inside Photonics only, so it works from any of the app's windows while one of
 * them has focus. `system-wide` additionally registers the key with the OS while the app is in the
 * background, which takes it away from every other application for as long as it is armed.
 *
 * The OS hook is deliberately dropped whenever a Photonics window takes focus, handing back to the
 * in-app listener. That is what keeps Escape closing dialogs while the app is actually in use.
 *
 * The two keys behave differently on purpose. Escape is not a character anyone types, so it fires
 * everywhere and stands aside only for the things that want Escape itself. A backtick is typed, so
 * it stands aside while the focus is in a field and keeps its reach everywhere else.
 */

export const BLACKOUT_SHORTCUT_KEYS = ['escape', 'backquote'] as const

export type BlackoutShortcutKey = (typeof BLACKOUT_SHORTCUT_KEYS)[number]

export const DEFAULT_BLACKOUT_SHORTCUT_KEY: BlackoutShortcutKey = 'escape'

export const BLACKOUT_SHORTCUT_SCOPES = ['disabled', 'focused', 'system-wide'] as const

export type BlackoutShortcutScope = (typeof BLACKOUT_SHORTCUT_SCOPES)[number]

export const DEFAULT_BLACKOUT_SHORTCUT_SCOPE: BlackoutShortcutScope = 'focused'

/** Always resolved as a pair, so a window is never left applying one half of a change. */
export interface BlackoutShortcutBinding {
  key: BlackoutShortcutKey
  scope: BlackoutShortcutScope
}

export function isBlackoutShortcutKey(value: unknown): value is BlackoutShortcutKey {
  return typeof value === 'string' && (BLACKOUT_SHORTCUT_KEYS as readonly string[]).includes(value)
}

export function isBlackoutShortcutScope(value: unknown): value is BlackoutShortcutScope {
  return (
    typeof value === 'string' && (BLACKOUT_SHORTCUT_SCOPES as readonly string[]).includes(value)
  )
}

/** The pair a preferences object holds, with anything missing or unrecognised at its default. */
export function blackoutShortcutOf(prefs: {
  blackoutShortcutKey?: unknown
  blackoutShortcutScope?: unknown
}): BlackoutShortcutBinding {
  return {
    key: isBlackoutShortcutKey(prefs.blackoutShortcutKey)
      ? prefs.blackoutShortcutKey
      : DEFAULT_BLACKOUT_SHORTCUT_KEY,
    scope: isBlackoutShortcutScope(prefs.blackoutShortcutScope)
      ? prefs.blackoutShortcutScope
      : DEFAULT_BLACKOUT_SHORTCUT_SCOPE,
  }
}

/** A key press as the blackout key reads it: the physical key, the printed character, the chord. */
export interface BlackoutKeyPress {
  code: string
  key: string
  ctrl: boolean
  alt: boolean
  meta: boolean
}

/**
 * Whether a press is the blackout key bound to `key`.
 *
 * A chord is somebody else's shortcut. Cmd+backtick cycles windows on macOS, Ctrl+backtick toggles
 * a terminal panel by long habit, and AltGr+backtick is literally ctrl+alt on Windows. Shift does
 * not disqualify: shift+backtick is a tilde on the same physical key, and a panic press cannot
 * depend on whether Shift happened to be down.
 *
 * Escape matches on `key`, which is remap-independent: Caps Lock remapped to Escape, a common
 * setup, reports `key: 'Escape'` with `code: 'CapsLock'`, and matching the code would quietly lose
 * the panic key for those users.
 *
 * Backquote matches the physical position or the printed character, because neither alone covers
 * every layout. `code` binds the position, which is what muscle memory for a panic key really is,
 * but on a UK or ISO Mac keyboard that position is the section key and the one printing a backtick
 * reports `IntlBackslash`.
 */
export function isBlackoutKeyPress(press: BlackoutKeyPress, key: BlackoutShortcutKey): boolean {
  if (press.ctrl || press.alt || press.meta) return false
  if (key === 'escape') return press.key === 'Escape'
  return press.code === 'Backquote' || press.key === '`' || press.key === '~'
}
