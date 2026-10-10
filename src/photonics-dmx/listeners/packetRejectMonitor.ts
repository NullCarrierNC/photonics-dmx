import { monotonicNowMs } from '../../shared/time'

/** Rejected datagrams in one window that say a game is sending a format this build cannot read. */
export const PACKET_REJECT_THRESHOLD = 20
export const PACKET_REJECT_WINDOW_MS = 10_000

/** What a monitor tells its listener when the stream turns unreadable and readable again. */
export interface PacketRejectMonitorHandlers {
  onUnrecognised: (datagramVersion: number | undefined) => void
  onReadable: () => void
}

/**
 * Watches a listener's rejected datagrams for a game sending a packet format this build does not
 * recognise: the threshold of rejections inside the window with no datagram accepted in it. It
 * announces that once, with the latest datagram version a rejection carried, and announces the
 * stream readable on the next accepted datagram, after which a new run of rejections counts again.
 */
export class PacketRejectMonitor {
  /** Times of the latest rejections, oldest first, at most the threshold of them. */
  private rejectedAt: number[] = []
  private lastAcceptedAt = -Infinity
  private lastVersion: number | undefined = undefined
  private tripped = false
  private readonly reasonsSeen = new Set<string>()

  constructor(
    private readonly handlers: PacketRejectMonitorHandlers,
    private readonly now: () => number = monotonicNowMs,
  ) {}

  /** Re-arms the monitor for a new listener session. */
  reset(): void {
    this.rejectedAt = []
    this.lastAcceptedAt = -Infinity
    this.lastVersion = undefined
    this.tripped = false
    this.reasonsSeen.clear()
  }

  /** True the first time a rejection reason comes up since the last reset, so each is logged once. */
  firstOfReason(reason: string): boolean {
    if (this.reasonsSeen.has(reason)) return false
    this.reasonsSeen.add(reason)
    return true
  }

  accepted(): void {
    this.lastAcceptedAt = this.now()
    if (!this.tripped) return
    this.tripped = false
    this.rejectedAt = []
    this.lastVersion = undefined
    this.handlers.onReadable()
  }

  rejected(datagramVersion?: number): void {
    if (this.tripped) return
    if (datagramVersion !== undefined) this.lastVersion = datagramVersion
    const now = this.now()
    this.rejectedAt.push(now)
    if (this.rejectedAt.length > PACKET_REJECT_THRESHOLD) this.rejectedAt.shift()
    const windowStart = now - PACKET_REJECT_WINDOW_MS
    this.tripped =
      this.rejectedAt.length === PACKET_REJECT_THRESHOLD &&
      this.rejectedAt[0] > windowStart &&
      this.lastAcceptedAt <= windowStart
    if (this.tripped) this.handlers.onUnrecognised(this.lastVersion)
  }
}
