import type { StrobeStateManager } from './StrobeStateManager'

/**
 * The Strobes Disabled gate, kept per light. A light's state carries a flash from when it arrives
 * while a strobe holds the slot until a newer state for that light arrives, so a frame re-sent
 * after the strobe ends still carries it. With the gate closed, such a strobe light goes out dark.
 */
export class StrobeFlashGate {
  /** Lights whose latest state arrived while a strobe held the slot. */
  private readonly _flashCarriers = new Set<string>()
  private _closed = false
  private _strobeHeld = false

  constructor(private readonly _strobeSlot: Pick<StrobeStateManager, 'getActive'>) {}

  /** New states arrived for `lightIds`, blended under the strobe slot as it stands. */
  public noteLightStates(lightIds: Iterable<string>): void {
    if (this._strobeSlot.getActive() !== null) {
      for (const lightId of lightIds) this._flashCarriers.add(lightId)
    } else if (this._flashCarriers.size > 0) {
      for (const lightId of lightIds) this._flashCarriers.delete(lightId)
    }
  }

  /** Reads the gate and the slot once for a frame. */
  public beginFrame(gateOpen: boolean): void {
    this._strobeHeld = this._strobeSlot.getActive() !== null
    this._closed = !gateOpen && (this._strobeHeld || this._flashCarriers.size > 0)
  }

  /** Whether this frame sends `lightId` dark. `strobeLightIds` is its rig's strobe group. */
  public suppresses(lightId: string, strobeLightIds: ReadonlySet<string>): boolean {
    return (
      this._closed &&
      strobeLightIds.has(lightId) &&
      (this._strobeHeld || this._flashCarriers.has(lightId))
    )
  }
}
