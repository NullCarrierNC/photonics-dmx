import { monotonicNowMs } from '../../shared/time'

/**
 * Holds a strobe stop until the strobe's first flash has been on for a given time, so a strobe the
 * game pulses for a few milliseconds still flashes once.
 */
export class StrobeStopHold {
  private timer: ReturnType<typeof setTimeout> | null = null

  /**
   * Calls `stop` once `holdMs` has passed since `startedAt` (monotonic ms), or at once if it has.
   * A stop already waiting is left to land.
   */
  public stopAfter(startedAt: number, holdMs: number, stop: () => void): void {
    if (this.timer) return
    const remaining = startedAt + holdMs - monotonicNowMs()
    if (remaining <= 0) {
      stop()
      return
    }
    this.timer = setTimeout(() => {
      this.timer = null
      stop()
    }, remaining)
  }

  /** Drops a waiting stop. */
  public cancel(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }
}
