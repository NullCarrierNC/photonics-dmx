import { app, BrowserWindow, globalShortcut, type WebContents } from 'electron'
import { isNativeDialogOpen, onNativeDialogChange } from './nativeDialogs'

/** Long enough to swallow the blur that precedes a focus when moving between our own windows. */
const RECONCILE_DEBOUNCE_MS = 50

/**
 * The accelerators that go back to the OS while a native dialog is up, since Escape cancels one.
 * The other keys a held binding can name, the backquote, function keys and chords, stay held.
 */
const DIALOG_ACCELERATORS: ReadonlySet<string> = new Set(['Escape'])

/**
 * OS-level shortcuts held only while no Photonics window has focus. Electron cannot observe a global
 * shortcut without consuming it, so a held key is taken from every other application, and handing
 * it back whenever one of our windows takes focus leaves the renderer's own listener in charge. A
 * focused window whose page has stopped has no listener, so it counts as not holding focus.
 * With no window open, as macOS allows, the keys go back to the other applications too. Electron
 * cannot tell a native dialog the app opened from another application having focus, so while one
 * is up only the keys a dialog answers to are given back, and the rest stay held.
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
    const focused = BrowserWindow.getFocusedWindow()
    const pageHasFocus = focused !== null && !focused.webContents.isCrashed()
    const inBackground = !pageHasFocus && BrowserWindow.getAllWindows().length > 0
    const dialogOpen = isNativeDialogOpen()
    const held = new Set(
      inBackground
        ? [...this.wanted.keys()].filter(
            (accelerator) => !(dialogOpen && DIALOG_ACCELERATORS.has(accelerator)),
          )
        : [],
    )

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

  /** A page that stops takes its listener with it until it loads again. */
  private readonly followPageGone = (_event: unknown, contents: WebContents): void => {
    this.scheduleReconcile()
    contents.once('did-finish-load', this.scheduleReconcile)
  }

  /** Gives a dialog its keys when it opens, and waits out the focus change when it closes. */
  private readonly followDialogs = (): void => {
    if (!isNativeDialogOpen()) {
      this.scheduleReconcile()
      return
    }
    if (this.reconcileTimer) clearTimeout(this.reconcileTimer)
    this.reconcile()
  }

  /** Starts watching focus, pages and the app's own dialogs. */
  public watch(): void {
    this.stopFollowingDialogs = onNativeDialogChange(this.followDialogs)
    app.on('render-process-gone', this.followPageGone)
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

  /** Releases every key and stops watching focus, pages and dialogs. */
  public dispose(): void {
    this.stopFollowingDialogs?.()
    this.stopFollowingDialogs = null
    if (this.reconcileTimer) clearTimeout(this.reconcileTimer)
    this.reconcileTimer = null
    app.removeListener('render-process-gone', this.followPageGone)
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
