import type { RGBIO } from '../types'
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
  /** When the latest frame with a strobe light to darken was computed, or null before any. */
  private _flashFrameAt: number | null = null

  constructor(private readonly _strobeSlot: Pick<StrobeStateManager, 'getActive'>) {}

  /** New states arrived for `lightIds`, blended under the strobe slot as it stands. */
  public noteLightStates(lightIds: Iterable<string>): void {
    if (this._strobeSlot.getActive() !== null) {
      for (const lightId of lightIds) this._flashCarriers.add(lightId)
    } else if (this._flashCarriers.size > 0) {
      for (const lightId of lightIds) this._flashCarriers.delete(lightId)
    }
  }

  /** Reads the gate and the slot once for a frame computed at `nowMs`. */
  public beginFrame(gateOpen: boolean, nowMs: number): void {
    this._strobeHeld = this._strobeSlot.getActive() !== null
    const hasFlash = this._strobeHeld || this._flashCarriers.size > 0
    if (hasFlash) this._flashFrameAt = nowMs
    this._closed = !gateOpen && hasFlash
  }

  /**
   * Whether a strobe holds the slot or a light carries a flash, or a frame computed at `sinceMs`
   * or later had either.
   */
  public hasFlashSince(sinceMs: number): boolean {
    if (this._strobeSlot.getActive() !== null || this._flashCarriers.size > 0) return true
    return this._flashFrameAt !== null && this._flashFrameAt >= sinceMs
  }

  /** Whether this frame sends `lightId` dark. `strobeLightIds` is its rig's strobe group. */
  public suppresses(lightId: string, strobeLightIds: ReadonlySet<string>): boolean {
    return (
      this._closed &&
      strobeLightIds.has(lightId) &&
      (this._strobeHeld || this._flashCarriers.has(lightId))
    )
  }

  /**
   * `lights` with each light this frame sends dark set to black, for a stage that reads one light
   * to colour another. `lights` itself when there is none.
   */
  public darken(
    lights: ReadonlyMap<string, Readonly<RGBIO>>,
    strobeLightIds: ReadonlySet<string>,
  ): ReadonlyMap<string, Readonly<RGBIO>> {
    if (!this._closed) {
      return lights
    }
    let darkened: Map<string, Readonly<RGBIO>> | null = null
    for (const lightId of strobeLightIds) {
      const state = lights.get(lightId)
      if (state === undefined || !this.suppresses(lightId, strobeLightIds)) {
        continue
      }
      darkened ??= new Map(lights)
      darkened.set(lightId, { ...state, red: 0, green: 0, blue: 0, intensity: 0 })
    }
    return darkened ?? lights
  }
}
