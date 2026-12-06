import { monotonicNowMs } from '../../shared/time'

/** How often the watchdog polls for silence, matching the YARG fallback poll. */
const POLL_MS = 500

/** Window used when a caller does not name one. */
export const DEFAULT_STROBE_WATCHDOG_MS = 2000

/**
 * Cuts a strobe that outlives the packets driving it, and reports the console going quiet once
 * per silence.
 *
 * A game that crashes, quits without a clean state packet or drops off the network mid-strobe
 * leaves the strobe running, and silence is the only sign.
 *
 * `windowMs` of 0 or less disables the cut and the report.
 */
export class StrobeWatchdog {
  private lastPacketAt = 0
  private strobeRunning = false
  private quietReported = false
  private timer: ReturnType<typeof setInterval> | null = null

  constructor(
    private readonly windowMs: number,
    private readonly onCut: () => void,
    private readonly onQuiet: () => void = () => {},
  ) {}

  /** Record a packet from the console. Resets the silence the watchdog measures. */
  packetSeen(): void {
    this.lastPacketAt = monotonicNowMs()
    this.quietReported = false
  }

  /** Whether a strobe is currently believed to be running. */
  setStrobeRunning(running: boolean): void {
    this.strobeRunning = running
  }

  /**
   * Whether the console has been silent long enough that a running strobe should not be trusted.
   * For callers that already own a pump and want to check on their own cadence.
   */
  hasLapsed(): boolean {
    if (this.windowMs <= 0) return false
    return monotonicNowMs() - this.lastPacketAt >= this.windowMs
  }

  /** Arm the poll. Callers that drive their own checks do not need this. */
  start(): void {
    if (this.timer) return
    this.packetSeen()
    this.timer = setInterval(() => this.check(), POLL_MS)
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    this.strobeRunning = false
  }

  /** Once the console has gone quiet, report it and cut the strobe if one is running. */
  check(): void {
    if (!this.hasLapsed()) return
    if (!this.quietReported) {
      this.quietReported = true
      this.onQuiet()
    }
    if (!this.strobeRunning) return
    this.strobeRunning = false
    this.onCut()
  }
}
