import type { DmxAccessory } from '../types/accessories'
import type { WireSenderId } from '../types/rigs'

/** One channel an enabled accessory writes into every frame. */
export interface AccessoryRow {
  channel: number
  value: number
  outputs?: WireSenderId[]
}

/**
 * The channels the enabled accessories write: a triggered accessory's at its on or off value by
 * whether it is firing, a fixed value accessory's at their values, and every one at 0 while held.
 * Owned for the life of the process, so a controller restart keeps the list, and read by each
 * publisher the graph builds.
 */
export class AccessoryOutputState {
  private accessories: DmxAccessory[] = []
  private readonly firing = new Set<string>()
  private rows: AccessoryRow[] = []
  private held = false
  private readonly listeners = new Set<() => void>()

  /** Calls `listener` after each change to the rows. Returns its unsubscribe. */
  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Takes a new list. A disabled or removed accessory stops firing and writes nothing. */
  public setAccessories(accessories: readonly DmxAccessory[]): void {
    this.accessories = accessories.filter((accessory) => accessory.enabled)
    const present = new Set(this.accessories.map((accessory) => accessory.id))
    for (const id of [...this.firing]) {
      if (!present.has(id)) this.firing.delete(id)
    }
    this.rebuild()
  }

  public setFiring(id: string, firing: boolean): void {
    if (this.firing.has(id) === firing) return
    const triggered = this.accessories.some((a) => a.id === id && a.type === 'triggered')
    if (firing && !triggered) return
    if (firing) this.firing.add(id)
    else this.firing.delete(id)
    this.rebuild()
  }

  /** Holds every accessory channel at 0, fixed value ones included, until released. */
  public setHeld(held: boolean): void {
    if (this.held === held) return
    this.held = held
    this.rebuild()
  }

  /** The enabled accessories, as the latest list left them. A new list is a new array. */
  public getAccessories(): readonly DmxAccessory[] {
    return this.accessories
  }

  public isFiring(id: string): boolean {
    return this.firing.has(id)
  }

  public getRows(): readonly AccessoryRow[] {
    return this.rows
  }

  private rebuild(): void {
    this.rows = this.accessories.flatMap((accessory) => {
      const outputs = accessory.outputs
      if (this.held) {
        return accessory.channels.map(({ channel }) => ({ channel, value: 0, outputs }))
      }
      if (accessory.type === 'fixed') {
        return accessory.channels.map(({ channel, value }) => ({ channel, value, outputs }))
      }
      const on = this.firing.has(accessory.id)
      return accessory.channels.map(({ channel, onValue, offValue }) => ({
        channel,
        value: on ? onValue : offValue,
        outputs,
      }))
    })
    for (const listener of [...this.listeners]) listener()
  }
}
