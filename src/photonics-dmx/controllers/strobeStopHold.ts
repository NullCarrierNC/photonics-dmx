import { monotonicNowMs } from '../../shared/time'
import type { Effect } from '../types'
import type { WaitCondition } from '../types/songEvents'
import { eventsBeforeStart, holdDelayMs, waitForDelayMs } from './sequencer/waitUntil'
import { reholdsFor, stopHoldUntil, type StrobeFlash } from './strobeStopPolicy'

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
    this.at(startedAt + holdMs, stop)
  }

  /**
   * Calls `stop` at `until()` (monotonic ms). A flash `litAt` reports as begun while the stop
   * waited is held for in turn, once, to the `until()` it gives. A stop already waiting is left to
   * land.
   */
  public stopAfterFlash(until: () => number, litAt: () => number | null, stop: () => void): void {
    if (this.timer) return
    const seenAt = litAt()
    this.at(until(), () => {
      if (reholdsFor(seenAt, litAt())) this.at(until(), stop)
      else stop()
    })
  }

  /** Drops a waiting stop. */
  public cancel(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  /** Calls `then` at `when` (monotonic ms), or at once if it has passed. */
  private at(when: number, then: () => void): void {
    const remaining = when - monotonicNowMs()
    if (remaining <= 0) {
      then()
      return
    }
    this.timer = setTimeout(() => {
      this.timer = null
      then()
    }, remaining)
  }
}

/**
 * Strobes another strobe replaced, each ended once the flash it was showing has been shown. A
 * strobe that has lit nothing ends at once.
 */
export class RetiringStrobes<C> {
  private readonly retiring = new Map<C, { hold: StrobeStopHold; flash: StrobeFlash }>()

  /** Ends `cue` with `stop` once `flash` has been at its level for `holdMs`. */
  public retire(cue: C, flash: StrobeFlash | null, holdMs: number, stop: (cue: C) => void): void {
    if (flash === null) {
      stop(cue)
      return
    }
    const hold = new StrobeStopHold()
    this.retiring.set(cue, { hold, flash })
    hold.stopAfter(stopHoldUntil(flash.litAt, flash, holdMs), 0, () => {
      this.retiring.delete(cue)
      stop(cue)
    })
  }

  /** Takes `cue` back, returning the flash it was showing, or null when it was not retiring. */
  public resume(cue: C): StrobeFlash | null {
    const retiring = this.retiring.get(cue)
    if (!retiring) return null
    retiring.hold.cancel()
    this.retiring.delete(cue)
    return retiring.flash
  }

  /** Ends every retiring strobe at once with `stop`. */
  public endAll(stop: (cue: C) => void): void {
    for (const [cue, { hold }] of [...this.retiring]) {
      hold.cancel()
      stop(cue)
    }
    this.retiring.clear()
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
 * that submission's first step draws, and how long until the flash reaches its level. A step
 * waiting on song events draws on the last of them. A flash drawn while an earlier one still fades
 * in reaches its level no sooner than that one. Where the lit step holds for a delay, it also
 * knows when the flash is due to turn dark: its own fade-in and that hold after it draws.
 */
export class StrobeFlashStart {
  private litAt: number | null = null
  /** The song event the latest lit step waits on, or null while none waits. */
  private waitingOn: WaitCondition | null = null
  private eventsLeft = 0
  /** How long after `litAt` the flash reaches its level. */
  private fadeMs = 0
  /** How long the waiting lit step fades in once it draws. */
  private waitingFadeMs = 0
  /** When the flash is due to turn dark, or null where its lit step holds for no known time. */
  private darkAt: number | null = null
  /** How long the waiting lit step holds once it reaches its level, or null for no known time. */
  private waitingHoldMs: number | null = null

  /** When the flash started (monotonic ms), or null while the strobe has lit nothing. */
  public get startedAt(): number | null {
    return this.litAt
  }

  /**
   * When the flash is due to turn dark (monotonic ms), or null where its lit step holds until an
   * event or for no time, so nothing says when it ends.
   */
  public get litUntil(): number | null {
    return this.darkAt
  }

  /** Notes an effect the strobe's cue put on the sequencer. */
  public submittedWithFade(effect: Effect): void {
    if (!showsLight(effect)) return
    const first = effect.transitions[0]
    const fadeMs = first.transform.duration
    const holdMs = holdDelayMs(first) > 0 ? holdDelayMs(first) : null
    this.waitingOn = null
    this.eventsLeft = 0
    switch (first.waitForCondition) {
      case 'none':
        this.lit(monotonicNowMs(), fadeMs, holdMs)
        return
      case 'delay':
        this.lit(monotonicNowMs() + waitForDelayMs(first), fadeMs, holdMs)
        return
      default:
        this.eventsLeft = eventsBeforeStart(first)
        if (this.eventsLeft === 0) {
          this.lit(monotonicNowMs(), fadeMs, holdMs)
        } else {
          this.waitingOn = first.waitForCondition
          this.waitingFadeMs = fadeMs
          this.waitingHoldMs = holdMs
        }
    }
  }

  /** Notes a song event, which draws a step waiting on it. */
  public event(condition: WaitCondition): void {
    if (condition !== this.waitingOn) return
    this.eventsLeft -= 1
    if (this.eventsLeft > 0) return
    this.waitingOn = null
    this.lit(monotonicNowMs(), this.waitingFadeMs, this.waitingHoldMs)
  }

  /** How long after {@link startedAt} the flash reaches its level. */
  public fadeInMs(): number {
    return this.fadeMs
  }

  /** The flash the strobe shows, or null while it has lit nothing. */
  public shown(): StrobeFlash | null {
    if (this.litAt === null) return null
    return { litAt: this.litAt, fadeInMs: this.fadeMs, litUntil: this.darkAt }
  }

  /**
   * Starts over from a flash at `startedAt` fading in for `fadeInMs`, not knowing when it turns
   * dark, with no step waiting.
   */
  public resetWithFade(startedAt: number | null, fadeInMs: number): void {
    this.litAt = startedAt
    this.fadeMs = fadeInMs
    this.darkAt = null
    this.waitingOn = null
    this.eventsLeft = 0
  }

  /** Starts over from `flash`, and when it turns dark where it says, or from no flash. */
  public resumeFrom(flash: StrobeFlash | null): void {
    this.resetWithFade(flash?.litAt ?? null, flash?.fadeInMs ?? 0)
    this.darkAt = flash?.litUntil ?? null
  }

  /**
   * A flash drawing from `at`, fading in for `fadeMs` and then holding for `holdMs`, null where
   * the hold is not a known time. Drawn while an earlier flash may still be lit, it turns dark no
   * sooner than that one, and where that one's end is not known, neither is this one's.
   */
  private lit(at: number, fadeMs: number, holdMs: number | null): void {
    const earlierLevelAt = this.litAt === null ? at : this.litAt + this.fadeMs
    const earlierLit = this.litAt !== null && (this.darkAt === null || this.darkAt > at)
    const darkAt = holdMs === null ? null : at + fadeMs + holdMs
    this.litAt = at
    this.fadeMs = Math.max(fadeMs, earlierLevelAt - at)
    if (!earlierLit) this.darkAt = darkAt
    else if (darkAt === null || this.darkAt === null) this.darkAt = null
    else this.darkAt = Math.max(this.darkAt, darkAt)
  }
}
