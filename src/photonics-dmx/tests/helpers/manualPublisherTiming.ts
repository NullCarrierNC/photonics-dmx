import type { PublisherTiming } from '../../controllers/DmxPublisher'

type Handle = ReturnType<typeof setTimeout>

/** A publisher clock and timers that move only when a test advances them. */
export class ManualPublisherTiming implements PublisherTiming {
  public t = 0
  private timers = new Map<Handle, { fireAt: number; cb: () => void }>()

  now(): number {
    return this.t
  }

  setTimer(cb: () => void, ms: number): Handle {
    // A cleared real handle, so each timer has its own key and nothing runs on the real clock.
    const handle = setTimeout(() => {}, 0)
    clearTimeout(handle)
    this.timers.set(handle, { fireAt: this.t + ms, cb })
    return handle
  }

  clearTimer(handle: Handle): void {
    this.timers.delete(handle)
  }

  /** Moves the clock on, firing the timers that come due in the order they fall due. */
  advance(ms: number): void {
    this.t += ms
    const due = [...this.timers.entries()]
      .filter(([, timer]) => timer.fireAt <= this.t)
      .sort(([, a], [, b]) => a.fireAt - b.fireAt)
    for (const [handle, timer] of due) {
      this.timers.delete(handle)
      timer.cb()
    }
  }
}
