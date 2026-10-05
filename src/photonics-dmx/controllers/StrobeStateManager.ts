import { EventEmitter } from 'events'
import type { StrobeSpeedSlot } from '../cues/types/cueTypes'
import type { MasterOutputState } from './MasterOutputState'

/** Which family of cues put the current strobe on the slot. */
export type StrobeOwner = 'net' | 'audio'

/** The Strobes Disabled switch, as the master output holds it. */
export type StrobeOutputGate = Pick<MasterOutputState, 'isStrobeOutputEnabled' | 'subscribe'>

const OUTPUT_DISABLED = 'outputDisabled'

/**
 * Tracks the currently active strobe speed slot so DMX publishing can drive hardware-strobe-channel
 * fixtures. Cue handlers (YARG/Audio/RB3) call {@link setActive} when a strobe cue takes or gives up
 * the strobe slot, and the {@link DmxPublisher} consults {@link getActive} each publish tick. The
 * app's one instance lives on its ChainFanout and is handed to both.
 *
 * The slot remembers who took it, and a release from any other owner leaves it alone. Audio never
 * runs beside YARG or RB3, since enabling any one input disables the others first. Taking the slot
 * is not restricted, since a starting strobe is a deliberate act and the later one wins.
 *
 * While Strobes Disabled no input starts a strobe, and disabling strobes stops each input's running
 * one. A slot built without the master output's gate is never disabled.
 *
 * Implemented as a small typed event emitter; consumers may subscribe to "change" if they need
 * push semantics, but the default usage is poll-per-frame.
 */
export class StrobeStateManager extends EventEmitter {
  private active: StrobeSpeedSlot | null = null
  private owner: StrobeOwner | null = null

  private readonly unsubscribeGate: () => void

  constructor(private readonly gate: StrobeOutputGate | null = null) {
    super()
    let enabled = this.isOutputEnabled()
    this.unsubscribeGate =
      gate?.subscribe((controls) => {
        const wasEnabled = enabled
        enabled = controls.strobeOutputEnabled
        if (wasEnabled && !enabled) this.emit(OUTPUT_DISABLED)
      }) ?? (() => {})
  }

  /** Stops following the gate, for a slot torn down while the master output lives on. */
  public dispose(): void {
    this.unsubscribeGate()
  }

  /** Whether a strobe may start. False while Strobes Disabled. */
  public isOutputEnabled(): boolean {
    return this.gate?.isStrobeOutputEnabled() ?? true
  }

  /**
   * Calls `listener` each time strobes go from enabled to disabled, for a running strobe to stop.
   * Returns its unsubscribe.
   */
  public onOutputDisabled(listener: () => void): () => void {
    this.on(OUTPUT_DISABLED, listener)
    return () => {
      this.off(OUTPUT_DISABLED, listener)
    }
  }

  public setActive(slot: StrobeSpeedSlot | null, owner: StrobeOwner): void {
    if (slot === null && this.owner !== null && this.owner !== owner) {
      return
    }
    this.owner = slot === null ? null : owner
    if (this.active === slot) {
      return
    }
    this.active = slot
    this.emit('change', slot)
  }

  /** Give up the slot whoever holds it. For a teardown that is taking everything down with it. */
  public reset(): void {
    this.owner = null
    if (this.active === null) {
      return
    }
    this.active = null
    this.emit('change', null)
  }

  public getActive(): StrobeSpeedSlot | null {
    return this.active
  }
}
