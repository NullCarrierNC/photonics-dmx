import { FocusGatedShortcuts } from './focusGatedShortcuts'
import { accessoryKeyAccelerator, type DmxAccessory } from '../photonics-dmx/types/accessories'
import type { AccessoryOutputState } from '../photonics-dmx/controllers/AccessoryOutputState'
import { createLogger } from '../shared/logger'
import { monotonicNowMs } from '../shared/time'

const log = createLogger('accessoryKeyShortcuts')

type KeyTarget = { id: string; trigger: number }

/**
 * The OS may report a held key again at its repeat rate and never reports the release, so a report
 * this soon after the last one for the same accelerator is the key still held. The gap is longer
 * than the slowest delay a keyboard setting gives before a held key starts to repeat.
 */
const HELD_KEY_GAP_MS = 1200

/** Each system-wide key trigger of an enabled triggered accessory, grouped by accelerator. */
function systemWideTargets(accessories: readonly DmxAccessory[]): Map<string, KeyTarget[]> {
  const byAccelerator = new Map<string, KeyTarget[]>()
  for (const accessory of accessories) {
    if (!accessory.enabled || accessory.type !== 'triggered') continue
    accessory.triggers.forEach((trigger, index) => {
      if (trigger.type !== 'key' || trigger.scope !== 'system-wide') return
      const accelerator = accessoryKeyAccelerator(trigger.binding)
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
 * system-wide trigger is always a one-shot, and a held key fires once.
 */
export class AccessoryKeyShortcuts {
  private onFire: ((target: KeyTarget) => void) | null = null
  private source: Pick<AccessoryOutputState, 'getAccessories' | 'subscribe'> | null = null
  private sourceList: readonly DmxAccessory[] | null = null
  private unsubscribe: (() => void) | null = null
  /** When the OS last reported each accelerator. */
  private readonly lastReport = new Map<string, number>()
  private readonly shortcuts = new FocusGatedShortcuts((accelerator) => {
    log.warn(
      `Could not register ${accelerator} as a system-wide accessory key, most likely because ` +
        'another application holds it. It still fires while Photonics has focus.',
    )
  })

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
    this.followSource()
    this.shortcuts.watch()
  }

  /** Rebinds to a new accessory list. Takes effect at once. */
  public set(accessories: readonly DmxAccessory[]): void {
    const shortcuts = new Map<string, () => void>()
    for (const [accelerator, targets] of systemWideTargets(accessories)) {
      shortcuts.set(accelerator, () => {
        const now = monotonicNowMs()
        const last = this.lastReport.get(accelerator)
        this.lastReport.set(accelerator, now)
        if (last !== undefined && now - last < HELD_KEY_GAP_MS) return
        for (const target of targets) this.onFire?.(target)
      })
    }
    this.shortcuts.set(shortcuts)
  }

  /** Releases every key and stops watching. Called from the application's own shutdown. */
  public dispose(): void {
    this.unsubscribe?.()
    this.unsubscribe = null
    this.shortcuts.dispose()
    this.onFire = null
    this.source = null
    this.sourceList = null
  }
}
