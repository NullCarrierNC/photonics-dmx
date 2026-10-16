import { app, BrowserWindow, globalShortcut } from 'electron'
import { isNativeDialogOpen, onNativeDialogChange } from './nativeDialogs'

/** Long enough to swallow the blur that precedes a focus when moving between our own windows. */
const RECONCILE_DEBOUNCE_MS = 50

/**
 * OS-level shortcuts held only while no Photonics window has focus. Electron cannot observe a global
 * shortcut without consuming it, so a held key is taken from every other application, and handing
 * it back whenever one of our windows takes focus leaves the renderer's own listener in charge.
 * With no window open, as macOS allows, the keys go back to the other applications too. A native
 * dialog the app opened counts as the app having focus, so its keys stay with the dialog.
 */
export class FocusGatedShortcuts {
  private wanted = new Map<string, () => void>()
  private readonly registered = new Set<string>()
  private readonly failuresLogged = new Set<string>()
  private reconcileTimer: NodeJS.Timeout | null = null
  private stopFollowingDialogs: (() => void) | null = null

  /** `onRefused` runs once per accelerator the OS will not give, until the next `set`. */
  constructor(private readonly onRefused: (accelerator: string) => void) {}

  private reconcile(): void {
    this.reconcileTimer = null
    const inBackground =
      BrowserWindow.getFocusedWindow() === null &&
      BrowserWindow.getAllWindows().length > 0 &&
      !isNativeDialogOpen()
    const held = inBackground ? new Set(this.wanted.keys()) : new Set<string>()

    // Releasing first frees a key that is changing before its replacement is taken.
    for (const accelerator of [...this.registered]) {
      if (held.has(accelerator)) continue
      globalShortcut.unregister(accelerator)
      this.registered.delete(accelerator)
    }
    for (const accelerator of held) {
      if (this.registered.has(accelerator)) continue
      if (globalShortcut.register(accelerator, () => this.wanted.get(accelerator)?.())) {
        this.registered.add(accelerator)
      } else if (!this.failuresLogged.has(accelerator)) {
        this.failuresLogged.add(accelerator)
        this.onRefused(accelerator)
      }
    }
  }

  private readonly scheduleReconcile = (): void => {
    if (this.reconcileTimer) clearTimeout(this.reconcileTimer)
    this.reconcileTimer = setTimeout(() => this.reconcile(), RECONCILE_DEBOUNCE_MS)
  }

  /** Releases at once when a dialog opens, and waits out the focus change when one closes. */
  private readonly followDialogs = (): void => {
    if (!isNativeDialogOpen()) {
      this.scheduleReconcile()
      return
    }
    if (this.reconcileTimer) clearTimeout(this.reconcileTimer)
    this.reconcile()
  }

  /** Starts watching focus and the app's own dialogs. */
  public watch(): void {
    this.stopFollowingDialogs = onNativeDialogChange(this.followDialogs)
    app.on('browser-window-focus', this.scheduleReconcile)
    app.on('browser-window-blur', this.scheduleReconcile)
    app.on('browser-window-created', this.scheduleReconcile)
    app.on('window-all-closed', this.scheduleReconcile)
    this.reconcile()
  }

  /**
   * Replaces the shortcuts, each an accelerator and what it runs. Takes effect at once, since a
   * change here is a deliberate user action, not a focus transient.
   */
  public set(shortcuts: ReadonlyMap<string, () => void>): void {
    this.wanted = new Map(shortcuts)
    this.failuresLogged.clear()
    if (this.reconcileTimer) clearTimeout(this.reconcileTimer)
    this.reconcile()
  }

  /** Releases every key and stops watching focus and dialogs. */
  public dispose(): void {
    this.stopFollowingDialogs?.()
    this.stopFollowingDialogs = null
    if (this.reconcileTimer) clearTimeout(this.reconcileTimer)
    this.reconcileTimer = null
    app.removeListener('browser-window-focus', this.scheduleReconcile)
    app.removeListener('browser-window-blur', this.scheduleReconcile)
    app.removeListener('browser-window-created', this.scheduleReconcile)
    app.removeListener('window-all-closed', this.scheduleReconcile)
    for (const accelerator of this.registered) globalShortcut.unregister(accelerator)
    this.registered.clear()
    this.wanted.clear()
    this.failuresLogged.clear()
  }
}
