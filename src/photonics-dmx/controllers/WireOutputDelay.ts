import { DelayedDispatchQueue } from './DelayedDispatchQueue'
import type { WireSendResult } from './wireSlotGovernor'
import type { WireSenderId } from '../types/rigs'

/** Time and timers, so the publisher's injected fakes drive the hold in tests. */
export interface WireOutputDelayTiming {
  now(): number
  setTimer(cb: () => void, ms: number): ReturnType<typeof setTimeout>
  clearTimer(handle: ReturnType<typeof setTimeout>): void
}

/** Where frames go once the delay lets them out, each with the tag it was sent with. */
export interface TaggedWireSink<Tag> {
  send(wireId: WireSenderId, buffer: Record<number, number>, tag: Tag): Promise<WireSendResult>
}

/** A frame waiting out the delay, with the resolver its caller's promise settles through. */
interface HeldSend<Tag> {
  wireId: WireSenderId
  buffer: Record<number, number>
  tag: Tag
  settle: (result: WireSendResult) => void
}

/**
 * Holds wire output for the lag compensation delay, leaving the IPC preview alone.
 *
 * Wire and preview come from one computed frame, and only the fixtures are immediate: a preview is
 * already late by its display's latency. Holding upstream would move both and correct neither.
 *
 * Sits below the output-rate governor, so the governor's dirty-skip and trailing timers stay on
 * real time. The buffer is copied on the way in because the governor reuses one per slot, and the
 * sender's promise is passed back so a failed send still reaches it. Every send settles: a held
 * frame that is dropped resolves `'dropped'`. A frame's tag travels with it to the sender.
 */
export class WireOutputDelay<Tag = void> {
  private readonly queue: DelayedDispatchQueue<HeldSend<Tag>>
  private passThrough = false
  /** A copy of the frame each wire was last handed, for {@link resendDelivered}. */
  private readonly delivered = new Map<WireSenderId, { buffer: Record<number, number>; tag: Tag }>()

  constructor(
    private readonly sender: TaggedWireSink<Tag>,
    timing: WireOutputDelayTiming,
    private readonly getDelayMs: () => number,
  ) {
    this.queue = new DelayedDispatchQueue<HeldSend<Tag>>(
      (held) => {
        this.deliver(held.wireId, held.buffer, held.tag).then(held.settle, () => held.settle(false))
      },
      this.getDelayMs,
      {
        now: () => timing.now(),
        setTimer: (cb, ms) => timing.setTimer(cb, ms),
        clearTimer: (handle) => timing.clearTimer(handle),
      },
    )
  }

  public send(
    wireId: WireSenderId,
    buffer: Record<number, number>,
    tag: Tag,
  ): Promise<WireSendResult> {
    // A frame goes straight out only with nothing held, so frames still waiting after the delay
    // drops to 0 leave ahead of it.
    if (this.passThrough || (this.getDelayMs() <= 0 && this.queue.pending === 0)) {
      return this.deliver(wireId, buffer, tag)
    }
    return new Promise<WireSendResult>((settle) => {
      this.queue.enqueue({ wireId, buffer: { ...buffer }, tag, settle })
    })
  }

  /**
   * Hands each listed wire the frame it was last handed, again, for a change the sender applies as
   * frames leave: the wire shows it at once and held frames keep their timing.
   */
  public resendDelivered(wireIds: readonly WireSenderId[]): void {
    for (const wireId of wireIds) {
      const last = this.delivered.get(wireId)
      if (last) void this.sender.send(wireId, last.buffer, last.tag)
    }
  }

  /** Forgets the last frame of each wire not in `wireIds`. */
  public retain(wireIds: ReadonlySet<WireSenderId>): void {
    for (const wireId of this.delivered.keys()) {
      if (!wireIds.has(wireId)) this.delivered.delete(wireId)
    }
  }

  /**
   * Runs an emission without the hold, for a change that acts as frames are computed. Frames
   * queued before it are stale the moment it lands, so they are dropped.
   */
  public emitNow(emit: () => void): void {
    this.clear()
    this.passThrough = true
    try {
      emit()
    } finally {
      this.passThrough = false
    }
  }

  private deliver(
    wireId: WireSenderId,
    buffer: Record<number, number>,
    tag: Tag,
  ): Promise<WireSendResult> {
    // One record per wire, refilled in place, so a frame sent straight out allocates nothing.
    let last = this.delivered.get(wireId)
    if (last === undefined) {
      last = { buffer: {}, tag }
      this.delivered.set(wireId, last)
    }
    for (const key of Object.keys(last.buffer)) delete last.buffer[Number(key)]
    Object.assign(last.buffer, buffer)
    last.tag = tag
    return this.sender.send(wireId, buffer, tag)
  }

  /** Drops what is held. Synchronous, so a caller can clear before blacking out. */
  public clear(): void {
    for (const held of this.queue.clear()) {
      held.settle('dropped')
    }
  }
}
