import { monotonicNowMs } from '../shared/time'

/**
 * The OS may report a held system-wide key again at its repeat rate and never reports the release,
 * so a report this soon after the last one for the same accelerator is the key still held. The gap
 * outlasts every Windows repeat delay and the default delays on macOS and Linux. The slowest macOS
 * and GNOME delays are longer, and there a held key counts as a second press once it repeats.
 */
const HELD_KEY_GAP_MS = 1200

/** Tells a fresh press of a system-wide key from the OS repeating one that is held down. */
export class HeldKeyFilter {
  /** When the OS last reported each accelerator. */
  private readonly lastReport = new Map<string, number>()

  /** Records a report for `accelerator`, true when it starts a new press. */
  public isFreshPress(accelerator: string): boolean {
    const now = monotonicNowMs()
    const last = this.lastReport.get(accelerator)
    this.lastReport.set(accelerator, now)
    return last === undefined || now - last >= HELD_KEY_GAP_MS
  }
}
