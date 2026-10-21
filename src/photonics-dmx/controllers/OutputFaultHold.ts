/**
 * Whether a fault holds every DMX output dark. Owned for the life of the process, so a publisher
 * the graph builds during the hold starts held, and read by each publisher on every send.
 */
export class OutputFaultHold {
  private held = false
  private readonly listeners = new Set<(held: boolean) => void>()

  /** Calls `listener` with the new value after each change. Returns its unsubscribe. */
  public subscribe(listener: (held: boolean) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  public setHeld(held: boolean): void {
    if (this.held === held) return
    this.held = held
    for (const listener of this.listeners) listener(held)
  }

  public isHeld(): boolean {
    return this.held
  }
}
