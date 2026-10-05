/**
 * The selection state each group id keeps while it is not registered: the state it had when it was
 * unregistered, or the one the stored selection gives it. An id that registers takes it back.
 */
export class HeldSelection<S> {
  private readonly held = new Map<string, S>()

  /** Keep the state of a group that is leaving. */
  public hold(groupId: string, state: S): void {
    this.held.set(groupId, state)
  }

  /**
   * Keep the stored selection for each known id `isRegistered` does not hold, with the state
   * `stateOf` gives it from whether the stored enabled ids include it.
   */
  public holdStored(
    enabledIds: readonly string[],
    knownIds: readonly string[],
    isRegistered: (groupId: string) => boolean,
    stateOf: (enabled: boolean) => S,
  ): void {
    const enabled = new Set(enabledIds)
    for (const groupId of knownIds) {
      if (!isRegistered(groupId)) this.held.set(groupId, stateOf(enabled.has(groupId)))
    }
  }

  /** Release the state held for a group that registers, or undefined when none is held. */
  public take(groupId: string): S | undefined {
    const state = this.held.get(groupId)
    this.held.delete(groupId)
    return state
  }

  /** Move the state held for a group to the id it registers under next. */
  public move(fromId: string, toId: string): void {
    const state = this.take(fromId)
    if (state !== undefined) this.held.set(toId, state)
  }

  public clear(): void {
    this.held.clear()
  }
}
