/**
 * How quickly a change can reach the rig: the sequencer renders one frame per clock tick, the DMX
 * publisher sends at most its output rate and each wire output at most its own.
 */

function rateOrZero(hz: number): number {
  return Number.isFinite(hz) && hz > 0 ? hz : 0
}

/**
 * The publisher's rate and the slowest wire output's, recorded by each as it changes, so the rigs
 * it sends size flashes to what the slowest output shows.
 */
export class OutputPacing {
  private publisherHz = 0
  private wireHz = 0
  private readonly wireRateListeners = new Set<() => void>()

  /** Records the rate the DMX publisher sends at. 0 or less when it sends every frame. */
  public setPublisherRateHz(hz: number): void {
    this.publisherHz = rateOrZero(hz)
  }

  /** Records the slowest rate among the enabled wire outputs. 0 or less when none paces itself. */
  public setWireRateHz(hz: number): void {
    this.wireHz = rateOrZero(hz)
    for (const listener of this.wireRateListeners) listener()
  }

  /**
   * Calls `listener` after each wire rate record, which a sender manager makes on every change to
   * its enabled wire outputs. Returns its unsubscribe.
   */
  public onWireRateRecorded(listener: () => void): () => void {
    this.wireRateListeners.add(listener)
    return () => {
      this.wireRateListeners.delete(listener)
    }
  }

  /** The slowest rate a frame reaches the wire at, 0 when every frame is sent. */
  public outputRateHz(): number {
    if (this.publisherHz > 0 && this.wireHz > 0) {
      return Math.min(this.publisherHz, this.wireHz)
    }
    return this.publisherHz || this.wireHz
  }
}

/**
 * The shortest a light can hold one state and still be seen: a frame to start in and a frame to
 * be shown in, and two sends to reach the fixture.
 */
export function shortestShownMs(frameIntervalMs: number, outputRateHz: number): number {
  const sendIntervalMs = outputRateHz > 0 ? 1000 / outputRateHz : 0
  return Math.max(frameIntervalMs * 2, sendIntervalMs * 2)
}

/**
 * How long a strobe's first flash stays lit, counted from the strobe command: the frame it is drawn
 * in, a send the frame before can hold it back for, then the shortest flash. Each speed's first
 * lit half and a stop's hold last at least this long, so the flash reaches the wire whole.
 */
export function firstFlashMs(frameIntervalMs: number, outputRateHz: number): number {
  const sendIntervalMs = outputRateHz > 0 ? 1000 / outputRateHz : 0
  return frameIntervalMs + sendIntervalMs + shortestShownMs(frameIntervalMs, outputRateHz)
}
