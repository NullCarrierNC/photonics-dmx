import { monotonicNowMs } from '../../shared/time'
import type { Effect } from '../types'

/**
 * Holds a strobe stop until a flash has been on for a given time: the strobe's first flash, so a
 * strobe the game pulses for a few milliseconds still flashes once, or the flash a stop lands in.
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

/** Whether an effect's first step lights the lights it draws on, as a strobe's lit half does. */
export function showsLight(effect: Effect): boolean {
  const color = effect.transitions[0]?.transform.color
  if (!color || (color.opacity ?? 1) <= 0) return false
  return color.red + color.green + color.blue + color.intensity > 0
}
