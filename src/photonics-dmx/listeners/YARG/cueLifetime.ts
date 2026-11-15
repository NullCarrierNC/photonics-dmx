import type { CueType } from '../../cues/types/cueTypes'
import type { DwellSchedulePayload } from '../../processors/dwellTimer'

/** Countdown state pushed to the renderer for the max cue time display. */
export type CueLifetimeSchedulePayload = DwellSchedulePayload

/** The countdown last handed to the renderer, in the monotonic frame `expires` runs on. */
type ReportedLifetime = {
  startedAt: number
  lifetimeMs: number
  deadlineWallMs: number
  pending: boolean
}

/**
 * Times the lighting cue a YARG song holds, so a cue held past its lifetime can move to another
 * group on a beat. A lifetime of 0 or less never expires.
 *
 * Each change to the countdown goes to `onChange`: a new lifetime starting, the lifetime running
 * out ahead of its beat, the Max Cue Time changing mid-hold, and the countdown clearing. The
 * monotonic `now` decides all of it, and the wall-clock deadline is derived only for the payload.
 */
export class CueLifetime {
  private cueType: CueType | null = null
  private startedAt = 0
  private reported: ReportedLifetime | null = null

  constructor(
    private readonly getLifetimeMs: () => number,
    private readonly onChange: (payload: CueLifetimeSchedulePayload) => void = () => {},
  ) {}

  /**
   * Records `cueType` as the frame's cue and answers whether it expires now: the same cue type
   * held past the lifetime, on a frame carrying a beat. An expiring cue starts a new lifetime.
   */
  expires(cueType: CueType, onBeat: boolean, now: number): boolean {
    const lifetimeMs = this.getLifetimeMs()
    if (cueType !== this.cueType) {
      this.cueType = cueType
      this.startedAt = now
      this.report(lifetimeMs, now)
      return false
    }
    if (!onBeat || lifetimeMs <= 0 || now - this.startedAt < lifetimeMs) {
      this.report(lifetimeMs, now)
      return false
    }
    this.startedAt = now
    this.report(lifetimeMs, now)
    return true
  }

  /** The countdown last handed to `onChange`, for a window that starts following it mid-hold. */
  lastSchedule(): CueLifetimeSchedulePayload {
    const last = this.reported
    return last === null
      ? { deadlineMs: null, pending: false }
      : { deadlineMs: last.deadlineWallMs, pending: last.pending }
  }

  /** Forgets the held cue, so the next one starts a new lifetime. */
  reset(): void {
    this.cueType = null
    this.clear()
  }

  /** Hands the renderer the held cue's countdown when it differs from the last one sent. */
  private report(lifetimeMs: number, now: number): void {
    if (lifetimeMs <= 0) {
      this.clear()
      return
    }
    const pending = now - this.startedAt >= lifetimeMs
    const last = this.reported
    const sameLifetime =
      last !== null && last.startedAt === this.startedAt && last.lifetimeMs === lifetimeMs
    if (sameLifetime && last.pending === pending) return
    const deadlineWallMs = sameLifetime
      ? last.deadlineWallMs
      : Date.now() + (this.startedAt + lifetimeMs - now)
    this.reported = { startedAt: this.startedAt, lifetimeMs, deadlineWallMs, pending }
    this.onChange({ deadlineMs: deadlineWallMs, pending })
  }

  /** Tells the renderer there is no countdown, once. */
  private clear(): void {
    if (this.reported === null) return
    this.reported = null
    this.onChange({ deadlineMs: null, pending: false })
  }
}
