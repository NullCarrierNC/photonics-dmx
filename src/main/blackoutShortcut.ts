import { FocusGatedShortcuts } from './focusGatedShortcuts'
import { HeldKeyFilter } from './heldKeyFilter'
import {
  DEFAULT_BLACKOUT_SHORTCUT_KEY,
  DEFAULT_BLACKOUT_SHORTCUT_SCOPE,
  type BlackoutShortcutBinding,
  type BlackoutShortcutKey,
  type BlackoutShortcutScope,
} from '../shared/blackoutShortcut'
import { createLogger } from '../shared/logger'

const log = createLogger('blackoutShortcut')

/**
 * The OS-level half of the blackout shortcut, for `system-wide` only.
 *
 * Electron has no way to observe a global shortcut without consuming it, so an armed key is taken
 * from every other application. That is only tolerable because the hook is held exclusively while
 * Photonics is in the background: as soon as one of our windows takes focus the hook is dropped and
 * the renderer's own listener takes over, which is what leaves the key free to close dialogs and
 * deselect cue nodes while the app is being used. While a native dialog the app opened is up,
 * Escape goes back to the OS so it cancels the dialog, and the backquote stays held, since the user
 * may have left the dialog and gone to the game. With no window open, as macOS allows, the key goes
 * back to the other applications until a window opens again.
 */

/**
 * Electron 43 types an accelerator as a bare string, so a wrong spelling here is a `register` that
 * returns false at runtime rather than a compile error. The backtick spelling is the one to suspect
 * first if the system-wide binding never arms, which is why the warning below names it.
 */
const ACCELERATORS: Record<BlackoutShortcutKey, string> = {
  escape: 'Escape',
  backquote: '`',
}

/**
 * Holds the OS hook for one application. Application owns the one instance, so the binding, the
 * held accelerator and the focus listeners live and die with it.
 */
export class BlackoutShortcut {
  private key: BlackoutShortcutKey = DEFAULT_BLACKOUT_SHORTCUT_KEY
  private scope: BlackoutShortcutScope = DEFAULT_BLACKOUT_SHORTCUT_SCOPE
  private onToggle: (() => void) | null = null
  private readonly heldKeys = new HeldKeyFilter()
  private readonly shortcuts = new FocusGatedShortcuts((accelerator) => {
    // The binding still works while Photonics has focus, so the preference stays on.
    log.warn(
      `Could not register ${accelerator} as a system-wide shortcut, most likely because another ` +
        'application holds it. The key still toggles blackout while Photonics has focus.',
    )
  })

  private apply(): void {
    const accelerator = ACCELERATORS[this.key]
    const toggle = (): void => {
      if (this.heldKeys.isFreshPress(accelerator)) this.onToggle?.()
    }
    this.shortcuts.set(this.scope === 'system-wide' ? new Map([[accelerator, toggle]]) : new Map())
  }

  /**
   * Starts watching focus so the OS hook is held only while no Photonics window has it.
   *
   * `toggle` runs on the main process, reading and writing the authoritative state directly rather
   * than asking a renderer, since in this mode there may be no focused window to ask.
   */
  public init(toggle: () => void, binding: BlackoutShortcutBinding): void {
    this.onToggle = toggle
    this.key = binding.key
    this.scope = binding.scope
    this.apply()
    this.shortcuts.watch()
  }

  /** Applies a preference change. Takes effect without a restart. */
  public set(next: BlackoutShortcutBinding): void {
    // Both fields, because a key change with the scope unchanged still has to re-arm.
    if (next.key === this.key && next.scope === this.scope) {
      return
    }
    this.key = next.key
    this.scope = next.scope
    this.apply()
  }

  /**
   * Releases the hook and stops watching focus.
   *
   * Called from the application's own shutdown, not from `will-quit`: the quit path ends in
   * `app.exit()`, which never emits it.
   */
  public dispose(): void {
    this.shortcuts.dispose()
    this.onToggle = null
    this.key = DEFAULT_BLACKOUT_SHORTCUT_KEY
    this.scope = DEFAULT_BLACKOUT_SHORTCUT_SCOPE
  }
}
