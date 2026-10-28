import { EventEmitter } from 'events'

/**
 * A yes-or-no answer about the rig graph that each rig's cue handler claims for its own rig,
 * such as whether the star power overlay shows or a chart holds the look. The answer is yes while
 * any rig claims it. Emits `change` with the new answer each time it changes.
 */
export class RigClaimState extends EventEmitter {
  private readonly claimants = new Set<object>()

  public set(claimant: object, claims: boolean): void {
    const before = this.claimants.size > 0
    if (claims) this.claimants.add(claimant)
    else this.claimants.delete(claimant)
    const after = this.claimants.size > 0
    if (after !== before) this.emit('change', after)
  }
}
