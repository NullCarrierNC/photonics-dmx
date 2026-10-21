import { CUE_GROUP_WEIGHT_DEFAULT, type CueGroupWeights } from '../../../shared/cueGroupWeights'

/**
 * The winner of a weighted pick. `lastResort` is set when every candidate is weighted 0 while a
 * group in the wider pool is weighted above 0, so the winner played only because no group the
 * domain favours could serve the pick.
 */
export interface GroupPick {
  groupId: string
  lastResort: boolean
}

/**
 * A domain's group weights, used wherever the domain picks a group at random. A candidate wins in
 * proportion to its weight among the candidates for that pick, and a group with no weight stored
 * takes the default, so groups left alone have an equal chance. A group weighted 0 wins only when
 * every candidate is weighted 0.
 */
export class GroupWeights {
  private weights = new Map<string, number>()

  /** Replace the weights. */
  set(weights: Readonly<CueGroupWeights>): void {
    this.weights = new Map(Object.entries(weights))
  }

  /** A group's weight, the default when none is stored. */
  weightOf(groupId: string): number {
    return this.weights.get(groupId) ?? CUE_GROUP_WEIGHT_DEFAULT
  }

  /**
   * One of the candidates by weight, or undefined when there are none. `pool` is every group the
   * domain could pick from, which decides whether an all-0 roll is a last resort.
   */
  pick(
    candidates: readonly string[],
    randomFn: () => number = Math.random,
    pool: readonly string[] = candidates,
  ): GroupPick | undefined {
    if (candidates.length === 0) return undefined
    const weights = candidates.map((id) => this.weightOf(id))
    const total = weights.reduce((sum, weight) => sum + weight, 0)
    if (total === 0) {
      return {
        groupId: candidates[Math.floor(randomFn() * candidates.length)],
        lastResort: pool.some((id) => this.weightOf(id) > 0),
      }
    }
    const roll = randomFn() * total
    let upper = 0
    let last = candidates[0]
    for (let i = 0; i < candidates.length; i++) {
      if (weights[i] === 0) continue
      upper += weights[i]
      last = candidates[i]
      if (roll < upper) return { groupId: last, lastResort: false }
    }
    return { groupId: last, lastResort: false }
  }
}
