/** What holds the outputs dark: a controller fault, the machine's sleep or a session end. */
type OutputHolder = 'fault' | 'sleep' | 'sessionEnd'

/**
 * Whether anything holds every DMX output dark. Owned for the life of the process, so a publisher
 * the graph builds during the hold starts held, and read by each publisher on every send. The
 * outputs stay held while any holder holds them.
 */
export class OutputFaultHold {
  private readonly holders = new Set<OutputHolder>()
  private readonly listeners = new Set<(held: boolean) => void>()

  /**
   * Calls `listener` with the new value each time the outputs go from free to held or back.
   * Returns its unsubscribe.
   */
  public subscribe(listener: (held: boolean) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Takes or lets go of the hold for `holder`, a fault unless another is named. */
  public setHeld(held: boolean, holder: OutputHolder = 'fault'): void {
    const wasHeld = this.isHeld()
    if (held) this.holders.add(holder)
    else this.holders.delete(holder)
    if (this.isHeld() === wasHeld) return
    for (const listener of this.listeners) listener(held)
  }

  public isHeld(): boolean {
    return this.holders.size > 0
  }
}
