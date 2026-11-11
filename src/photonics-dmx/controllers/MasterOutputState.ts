/** Bounds for the master dimmer, expressed as a percent of full output. */
export const MASTER_DIMMER_MIN_PERCENT = 0
export const MASTER_DIMMER_MAX_PERCENT = 100
export const DEFAULT_MASTER_DIMMER_PERCENT = 100

/** Wire shape for reading the current controls back into the UI. */
export interface MasterOutputSnapshot {
  dimmerPercent: number
  blackout: boolean
  strobeOutputEnabled: boolean
  /** When false, no DMX accessory fires and every accessory channel writes 0. */
  accessoriesOutputEnabled: boolean
}

/** The fields a caller may change in one go. Anything absent is left as it is. */
export type MasterOutputUpdate = Partial<MasterOutputSnapshot>

/** Called with the controls as a change left them. */
export type MasterOutputListener = (snapshot: MasterOutputSnapshot) => void

/**
 * The global output controls: master dimmer, blackout latch, and the strobe output gate.
 * {@link DmxPublisher} applies the level and the gates to every frame it sends. Blackout zeroes
 * every channel on every wire, aim and fixture mode included. While it holds the publisher sends
 * no look, and each wire sender keeps repeating the zero universe at its own refresh rate.
 *
 * Owned by ControllerManager and injected the way VenueFrameProcessor is, rather than held on the
 * publisher, because a controller restart rebuilds the publisher: state living there would
 * silently release a blackout the operator had armed.
 *
 * Blackout is deliberately session-only. The dimmer level and the strobe gate persist through
 * AppPreferences and are seeded in when the controller graph first builds.
 *
 * Subscribers hear each change that moves a control, once per {@link update}, whoever wrote it.
 */
export class MasterOutputState {
  private _dimmerPercent: number = DEFAULT_MASTER_DIMMER_PERCENT
  private _blackout: boolean = false
  private _strobeOutputEnabled: boolean = true
  private _accessoriesOutputEnabled: boolean = true
  private readonly _listeners = new Set<MasterOutputListener>()

  /** Calls `listener` after each change that moves a control. Returns its unsubscribe. */
  public subscribe(listener: MasterOutputListener): () => void {
    this._listeners.add(listener)
    return () => {
      this._listeners.delete(listener)
    }
  }

  /** Applies the given controls together, notifying once when any of them moved. */
  public update(update: MasterOutputUpdate): void {
    const before = this.getSnapshot()
    if (update.dimmerPercent !== undefined) {
      this._setDimmerPercent(update.dimmerPercent)
    }
    if (update.blackout !== undefined) {
      this._blackout = update.blackout
    }
    if (update.strobeOutputEnabled !== undefined) {
      this._strobeOutputEnabled = update.strobeOutputEnabled
    }
    if (update.accessoriesOutputEnabled !== undefined) {
      this._accessoriesOutputEnabled = update.accessoriesOutputEnabled
    }
    const after = this.getSnapshot()
    if (
      after.dimmerPercent === before.dimmerPercent &&
      after.blackout === before.blackout &&
      after.strobeOutputEnabled === before.strobeOutputEnabled &&
      after.accessoriesOutputEnabled === before.accessoriesOutputEnabled
    ) {
      return
    }
    for (const listener of [...this._listeners]) {
      listener(after)
    }
  }

  public getDimmerPercent(): number {
    return this._dimmerPercent
  }

  /**
   * Clamps to 0-100 and rounds. The value reaches DMX through `scaleDmxValueByPercent`, which
   * expects an integer percent, and prefs on disk bypass IPC validation.
   */
  public setDimmerPercent(percent: number): void {
    this.update({ dimmerPercent: percent })
  }

  private _setDimmerPercent(percent: number): void {
    if (typeof percent !== 'number' || !Number.isFinite(percent)) {
      return
    }
    this._dimmerPercent = Math.max(
      MASTER_DIMMER_MIN_PERCENT,
      Math.min(MASTER_DIMMER_MAX_PERCENT, Math.round(percent)),
    )
  }

  public isBlackoutActive(): boolean {
    return this._blackout
  }

  public setBlackout(active: boolean): void {
    this.update({ blackout: active })
  }

  public isStrobeOutputEnabled(): boolean {
    return this._strobeOutputEnabled
  }

  public setStrobeOutputEnabled(enabled: boolean): void {
    this.update({ strobeOutputEnabled: enabled })
  }

  public isAccessoriesOutputEnabled(): boolean {
    return this._accessoriesOutputEnabled
  }

  public setAccessoriesOutputEnabled(enabled: boolean): void {
    this.update({ accessoriesOutputEnabled: enabled })
  }

  /**
   * The level for a frame: the dimmer level, or 0 while blacked out. Blackout overrides without
   * moving the level, so releasing it restores the operator's fader position untouched.
   */
  public getOutputPercent(): number {
    return this._blackout ? 0 : this._dimmerPercent
  }

  public getSnapshot(): MasterOutputSnapshot {
    return {
      dimmerPercent: this._dimmerPercent,
      blackout: this._blackout,
      strobeOutputEnabled: this._strobeOutputEnabled,
      accessoriesOutputEnabled: this._accessoriesOutputEnabled,
    }
  }
}
