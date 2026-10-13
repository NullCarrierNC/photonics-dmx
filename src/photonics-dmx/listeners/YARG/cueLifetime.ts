import type { CueType } from '../../cues/types/cueTypes'

/**
 * Times the lighting cue a YARG song holds, so a cue held past its lifetime can move to another
 * group on a beat. A lifetime of 0 or less never expires.
 */
export class CueLifetime {
  private cueType: CueType | null = null
  private startedAt = 0

  constructor(private readonly getLifetimeMs: () => number) {}

  /**
   * Records `cueType` as the frame's cue and answers whether it expires now: the same cue type
   * held past the lifetime, on a frame carrying a beat. An expiring cue starts a new lifetime.
   */
  expires(cueType: CueType, onBeat: boolean, now: number): boolean {
    if (cueType !== this.cueType) {
      this.cueType = cueType
      this.startedAt = now
      return false
    }
    const lifetimeMs = this.getLifetimeMs()
    if (!onBeat || lifetimeMs <= 0 || now - this.startedAt < lifetimeMs) return false
    this.startedAt = now
    return true
  }

  /** Forgets the held cue, so the next one starts a new lifetime. */
  reset(): void {
    this.cueType = null
  }
}
