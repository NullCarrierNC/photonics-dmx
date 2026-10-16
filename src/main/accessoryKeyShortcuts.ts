import { app, BrowserWindow, globalShortcut } from 'electron'
import type { AccessoryKeyBinding, DmxAccessory } from '../photonics-dmx/types/accessories'
import type { AccessoryOutputState } from '../photonics-dmx/controllers/AccessoryOutputState'
import { createLogger } from '../shared/logger'

const log = createLogger('accessoryKeyShortcuts')

/** Long enough to swallow the blur that precedes a focus when moving between our own windows. */
const RECONCILE_DEBOUNCE_MS = 50

const NAMED_KEYS: Record<string, string> = {
  Space: 'Space',
  Enter: 'Enter',
  Tab: 'Tab',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backquote: '`',
}

/** The Electron accelerator for a binding, or null for a key Electron cannot name. */
export function accessoryAccelerator(binding: AccessoryKeyBinding): string | null {
  const { code } = binding
  const key = /^Key[A-Z]$/.test(code)
    ? code.slice(3)
    : /^Digit\d$/.test(code)
      ? code.slice(5)
      : /^F\d{1,2}$/.test(code)
        ? code
        : /^Numpad\d$/.test(code)
          ? `num${code.slice(6)}`
          : NAMED_KEYS[code] ?? null
  if (key === null) return null
  const mods = [
    binding.ctrl ? 'Control' : null,
    binding.alt ? 'Alt' : null,
    binding.shift ? 'Shift' : null,
    binding.meta ? 'Super' : null,
  ].filter((mod): mod is string => mod !== null)
  return [...mods, key].join('+')
}

type KeyTarget = { id: string; trigger: number }

/** Each system-wide key trigger of an enabled triggered accessory, grouped by accelerator. */
function systemWideTargets(accessories: readonly DmxAccessory[]): Map<string, KeyTarget[]> {
  const byAccelerator = new Map<string, KeyTarget[]>()
  for (const accessory of accessories) {
    if (!accessory.enabled || accessory.type !== 'triggered') continue
    accessory.triggers.forEach((trigger, index) => {
      if (trigger.type !== 'key' || trigger.scope !== 'system-wide') return
      const accelerator = accessoryAccelerator(trigger.binding)
      if (accelerator === null) {
        log.warn(`${accessory.name}: ${trigger.binding.code} cannot be bound system wide`)
        return
      }
      byAccelerator.set(accelerator, [
        ...(byAccelerator.get(accelerator) ?? []),
        { id: accessory.id, trigger: index },
      ])
    })
  }
  return byAccelerator
}

/**
 * The OS-level half of the accessory key triggers, for the system-wide ones only.
 *
 * As with the blackout key, each accelerator is held only while no Photonics window has focus, and
 * the renderer's own listener takes over while one does. The OS reports no key release, so a
 * system-wide trigger is always a one-shot.
 */
export class AccessoryKeyShortcuts {
  private onFire: ((target: KeyTarget) => void) | null = null
  private targets = new Map<string, KeyTarget[]>()
  private readonly registered = new Set<string>()
  private readonly failuresLogged = new Set<string>()
  private reconcileTimer: NodeJS.Timeout | null = null
  private source: Pick<AccessoryOutputState, 'getAccessories' | 'subscribe'> | null = null
  private sourceList: readonly DmxAccessory[] | null = null
  private unsubscribe: (() => void) | null = null

  private reconcile(): void {
    this.reconcileTimer = null
    const inBackground =
      BrowserWindow.getFocusedWindow() === null && BrowserWindow.getAllWindows().length > 0
    const wanted = inBackground ? new Set(this.targets.keys()) : new Set<string>()

    for (const accelerator of [...this.registered]) {
      if (wanted.has(accelerator)) continue
      globalShortcut.unregister(accelerator)
      this.registered.delete(accelerator)
    }
    for (const accelerator of wanted) {
      if (this.registered.has(accelerator)) continue
      const fire = (): void => {
        for (const target of this.targets.get(accelerator) ?? []) this.onFire?.(target)
      }
      if (globalShortcut.register(accelerator, fire)) {
        this.registered.add(accelerator)
      } else if (!this.failuresLogged.has(accelerator)) {
        this.failuresLogged.add(accelerator)
        log.warn(
          `Could not register ${accelerator} as a system-wide accessory key, most likely because ` +
            'another application holds it. It still fires while Photonics has focus.',
        )
      }
    }
  }

  private readonly scheduleReconcile = (): void => {
    if (this.reconcileTimer) clearTimeout(this.reconcileTimer)
    this.reconcileTimer = setTimeout(() => this.reconcile(), RECONCILE_DEBOUNCE_MS)
  }

  /** Takes the accessory list again when a save or the first graph build replaces it. */
  private readonly followSource = (): void => {
    const list = this.source?.getAccessories() ?? []
    if (list === this.sourceList) return
    this.sourceList = list
    this.set(list)
  }

  /**
   * Starts watching focus and the accessory list. `fire` runs on the main process for each
   * accessory a held key fires.
   */
  public init(
    fire: (target: KeyTarget) => void,
    source: Pick<AccessoryOutputState, 'getAccessories' | 'subscribe'>,
  ): void {
    this.onFire = fire
    this.source = source
    this.unsubscribe = source.subscribe(this.followSource)
    app.on('browser-window-focus', this.scheduleReconcile)
    app.on('browser-window-blur', this.scheduleReconcile)
    app.on('browser-window-created', this.scheduleReconcile)
    app.on('window-all-closed', this.scheduleReconcile)
    this.followSource()
  }

  /** Rebinds to a new accessory list. Takes effect at once. */
  public set(accessories: readonly DmxAccessory[]): void {
    this.targets = systemWideTargets(accessories)
    this.failuresLogged.clear()
    if (this.reconcileTimer) clearTimeout(this.reconcileTimer)
    this.reconcile()
  }

  /** Releases every key and stops watching. Called from the application's own shutdown. */
  public dispose(): void {
    if (this.reconcileTimer) clearTimeout(this.reconcileTimer)
    this.reconcileTimer = null
    this.unsubscribe?.()
    this.unsubscribe = null
    app.removeListener('browser-window-focus', this.scheduleReconcile)
    app.removeListener('browser-window-blur', this.scheduleReconcile)
    app.removeListener('browser-window-created', this.scheduleReconcile)
    app.removeListener('window-all-closed', this.scheduleReconcile)
    for (const accelerator of this.registered) globalShortcut.unregister(accelerator)
    this.registered.clear()
    this.targets.clear()
    this.onFire = null
    this.source = null
    this.sourceList = null
  }
}
