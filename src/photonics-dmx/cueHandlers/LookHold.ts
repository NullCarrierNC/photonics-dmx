import { CueType } from '../cues/types/cueTypes'
import type { RigClaimState } from './RigClaimState'

/**
 * Whether a rig's look is held: a chart blackout holds it until the chart moves on, and the
 * Fallback holds it while it plays. Strobe and star power cues are swallowed while it does, and
 * the rig claims the shared state, which the accessory triggers follow.
 */
export class LookHold {
  private blackout = false
  private fallback = false

  constructor(private readonly shared: RigClaimState) {}

  public get held(): boolean {
    return this.blackout || this.fallback
  }

  /** A chart blackout holds the look. */
  public chartBlackout(): void {
    this.blackout = true
    this.fallback = false
    this.publish()
  }

  /** A look plays: the chart moved on from a blackout, and the Fallback holds the look. */
  public lookPlays(cueType: CueType): void {
    this.blackout = false
    this.fallback = cueType === CueType.Fallback
    this.publish()
  }

  /** A song boundary, a stop, a session reset or a shutdown lets go. */
  public clear(): void {
    this.blackout = false
    this.fallback = false
    this.publish()
  }

  private publish(): void {
    this.shared.set(this, this.held)
  }
}
