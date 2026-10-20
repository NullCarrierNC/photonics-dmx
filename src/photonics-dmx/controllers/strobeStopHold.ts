import { monotonicNowMs } from '../../shared/time'
import type { Effect } from '../types'
import type { WaitCondition } from '../types/songEvents'
import { eventsBeforeStart, waitForDelayMs } from './sequencer/waitUntil'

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
function showsLight(effect: Effect): boolean {
  const color = effect.transitions[0]?.transform.color
  if (!color || (color.opacity ?? 1) <= 0) return false
  return color.red + color.green + color.blue + color.intensity > 0
}

/**
 * When the flash a strobe shows started: its latest submission that lights the lights, from when
 * that submission's first step draws. A step waiting on song events draws on the last of them.
 */
export class StrobeFlashStart {
  private litAt: number | null = null
  /** The song event the latest lit step waits on, or null while none waits. */
  private waitingOn: WaitCondition | null = null
  private eventsLeft = 0

  /** When the flash started (monotonic ms), or null while the strobe has lit nothing. */
  public get startedAt(): number | null {
    return this.litAt
  }

  /** Notes an effect the strobe's cue put on the sequencer. */
  public submitted(effect: Effect): void {
    if (!showsLight(effect)) return
    const first = effect.transitions[0]
    this.waitingOn = null
    this.eventsLeft = 0
    switch (first.waitForCondition) {
      case 'none':
        this.litAt = monotonicNowMs()
        return
      case 'delay':
        this.litAt = monotonicNowMs() + waitForDelayMs(first)
        return
      default:
        this.eventsLeft = eventsBeforeStart(first)
        if (this.eventsLeft === 0) this.litAt = monotonicNowMs()
        else this.waitingOn = first.waitForCondition
    }
  }

  /** Notes a song event, which draws a step waiting on it. */
  public event(condition: WaitCondition): void {
    if (condition !== this.waitingOn) return
    this.eventsLeft -= 1
    if (this.eventsLeft > 0) return
    this.waitingOn = null
    this.litAt = monotonicNowMs()
  }

  /** Starts over from `startedAt`, with no step waiting. */
  public reset(startedAt: number | null = null): void {
    this.litAt = startedAt
    this.waitingOn = null
    this.eventsLeft = 0
  }

  /** How long the latest lit submission's first step fades in. */
  private fadeMs = 0

  /** Notes an effect as {@link submitted} does, and keeps how long a lit first step fades in. */
  public submittedWithFade(effect: Effect): void {
    this.submitted(effect)
    if (showsLight(effect)) this.fadeMs = effect.transitions[0].transform.duration
  }

  /** How long the flash that began at {@link startedAt} fades in before it reaches its level. */
  public fadeInMs(): number {
    return this.fadeMs
  }

  /** Starts over as {@link reset} does, from a flash at `startedAt` fading in for `fadeInMs`. */
  public resetWithFade(startedAt: number | null, fadeInMs: number): void {
    this.reset(startedAt)
    this.fadeMs = fadeInMs
  }
}
