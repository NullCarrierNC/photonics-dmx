// src/senders/BaseSender.ts
import { EventEmitter } from 'events'
import { monotonicNowMs } from '../../shared/time'

/** Sender type identifier for error reporting and auto-disable behaviour. */
export type SenderId = 'artnet' | 'sacn' | 'enttecpro' | 'opendmx' | 'ipc'

export interface SenderErrorOptions {
  /** Which sender raised the error; used instead of port heuristics. */
  senderId?: SenderId
  /** If true, the sender should be disabled (e.g. its socket could not be opened). */
  shouldDisable?: boolean
  /**
   * A frame that did not reach the network. The sender stays on, and its manager turns it off only
   * once its sends have gone on failing for NETWORK_SENDER_FAILURE_DISABLE_MS.
   */
  failedSend?: boolean
  /** Optional error code (e.g. 'ENETUNREACH'). */
  code?: string
}

export class SenderError {
  /** Raw error for backwards compatibility and logging. */
  readonly err: unknown
  /** Human-readable message. */
  readonly message: string
  /** Which sender raised the error. */
  readonly senderId?: SenderId
  /** If true, the sender should be disabled. */
  readonly shouldDisable: boolean
  /** A frame that did not reach the network, see {@link SenderErrorOptions.failedSend}. */
  readonly failedSend: boolean
  /** Error code when available. */
  readonly code?: string

  constructor(err: unknown, options: SenderErrorOptions = {}) {
    this.err = err
    this.message = err instanceof Error ? err.message : String(err)
    this.senderId = options.senderId
    this.shouldDisable = options.shouldDisable === true
    this.failedSend = options.failedSend === true
    this.code =
      options.code ??
      (err && typeof err === 'object' && 'code' in err
        ? String((err as { code: unknown }).code)
        : undefined)
  }
}

function answer(callers: Array<(delivered: boolean) => void>, delivered: boolean): void {
  for (const resolve of callers) {
    resolve(delivered)
  }
}

export abstract class BaseSender {
  /**
   * Starts the sender.
   */
  public abstract start(): Promise<void>

  /**
   * Stops the sender.
   */
  public abstract stop(): Promise<void>

  /**
   * Put one frame on the wire, reporting whether it got there.
   *
   * A frame the throttle holds answers once its trailing flush has been sent, with that send's
   * result. A held frame that a newer send replaces answers true, since the newer frame reports
   * for the wire, and one dropped by a stop answers false.
   *
   * @param universeBuffer Pre-built universe buffer (channel -> value mapping).
   */
  public abstract send(universeBuffer: Record<number, number>): Promise<boolean>

  /**
   * Put one frame on the wire now, past the rate throttle. A frame the throttle holds is dropped
   * and answers true, as one a newer send replaces does. The next frame is rate limited from this
   * one, and the resend repeats this one.
   */
  public sendAtOnce(universeBuffer: Record<number, number>): Promise<boolean> {
    this.dropHeldFrame(true)
    return this.send(universeBuffer)
  }

  /**
   * Gets the universe number this sender is configured for.
   * @returns The universe number, or -1 for senders that handle all universes (e.g., IPC preview)
   */
  public abstract getUniverse(): number

  /**
   * Gets the configured network port for this sender, if applicable.
   * @returns The port number, or null for non-network senders (e.g. IPC, EnttecPro)
   */
  public getConfiguredPort(): number | null {
    return null
  }

  /** The one host this sender sends its frames to, or null for a sender not aimed at one host. */
  public getConfiguredHost(): string | null {
    return null
  }

  /** The most frames a second this sender sends, 0 when it sends each frame as it comes. */
  public getOutputRateHz(): number {
    return this.minIntervalMs > 0 ? 1000 / this.minIntervalMs : 0
  }

  /**
   * Verifies that the sender is ready to send data.
   * @throws Error if the sender is not started.
   */
  protected abstract verifySenderStarted(): void

  /** Emits 'SenderError' events. Shared by every wire sender so each doesn't reimplement it. */
  private readonly errorEmitter = new EventEmitter()

  /**
   * Registers an event listener for send errors.
   */
  public onSendError(listener: (error: SenderError) => void): void {
    this.errorEmitter.on('SenderError', listener)
  }

  /**
   * Removes an event listener for send errors.
   */
  public removeSendError(listener: (error: SenderError) => void): void {
    this.errorEmitter.off('SenderError', listener)
  }

  /** Emit a send error to registered listeners. */
  protected emitSenderError(error: SenderError): void {
    this.errorEmitter.emit('SenderError', error)
  }

  /** Registers a listener called with this sender's id for each frame that reaches the network. */
  public onSendDelivered(listener: (senderId: SenderId) => void): void {
    this.errorEmitter.on('SendDelivered', listener)
  }

  /** Removes a listener registered with {@link onSendDelivered}. */
  public removeSendDelivered(listener: (senderId: SenderId) => void): void {
    this.errorEmitter.off('SendDelivered', listener)
  }

  /** Reports a frame that reached the network. */
  protected reportSendDelivered(senderId: SenderId): void {
    this.errorEmitter.emit('SendDelivered', senderId)
  }

  /**
   * Reports an error a library raised on its own socket or serial port. It is marked to disable
   * this sender, so a failing device takes down its own output and nothing else.
   */
  protected reportLibraryError(err: unknown, senderId: SenderId): void {
    this.emitSenderError(new SenderError(err, { senderId, shouldDisable: true }))
  }

  /** Remove all registered send-error listeners. Used on stop/teardown. */
  protected removeAllSendErrorListeners(): void {
    this.errorEmitter.removeAllListeners('SenderError')
  }

  // --- Trailing-edge send throttle, shared by the network senders ---

  /** Min ms between packets on the wire. 0 sends every frame. */
  protected minIntervalMs: number = 0
  private lastSendTimeMs: number = 0
  /** Latest frame withheld by the throttle, flushed on the trailing edge. */
  private pendingBuffer: Record<number, number> | null = null
  private flushTimer: ReturnType<typeof setTimeout> | null = null
  /** Callers waiting on the held frame, answered when it goes out or is replaced or dropped. */
  private heldFrameCallers: Array<(delivered: boolean) => void> = []

  /**
   * Holds this frame when it falls inside the rate window, returning its eventual result, or
   * returns null when the caller should send it now.
   *
   * The newest held frame is kept and a single timer is armed to flush it, so the last frame of a
   * burst still reaches the wire. The frame is copied, since the publisher reuses its slot buffer,
   * so the flush sends the frame that was withheld.
   */
  protected throttleSend(universeBuffer: Record<number, number>): Promise<boolean> | null {
    if (this.minIntervalMs <= 0) {
      return null
    }
    const now = monotonicNowMs()
    const elapsed = now - this.lastSendTimeMs
    if (elapsed < this.minIntervalMs && this.lastSendTimeMs !== 0) {
      // The held frame is newer than the one a resend would repeat, and its flush re-arms it.
      this.cancelRefresh()
      this.pendingBuffer = { ...universeBuffer }
      if (!this.flushTimer) {
        this.flushTimer = setTimeout(() => {
          this.flushTimer = null
          const buffer = this.pendingBuffer
          const callers = this.takeHeldFrameCallers()
          this.pendingBuffer = null
          if (buffer) {
            void this.send(buffer).then((delivered) => answer(callers, delivered))
          }
        }, this.minIntervalMs - elapsed)
      }
      return new Promise((resolve) => this.heldFrameCallers.push(resolve))
    }
    this.lastSendTimeMs = now
    // A frame going out now supersedes any queued trailing frame.
    this.pendingBuffer = null
    answer(this.takeHeldFrameCallers(), true)
    return null
  }

  private takeHeldFrameCallers(): Array<(delivered: boolean) => void> {
    const callers = this.heldFrameCallers
    this.heldFrameCallers = []
    return callers
  }

  /** Drop a queued trailing frame and its timer. Used on stop, so a stopped sender stays quiet. */
  protected cancelThrottledSend(): void {
    this.dropHeldFrame(false)
  }

  /**
   * Drops the held frame with its flush timer and forgets the last send time, so the next frame
   * goes straight out. Its callers are answered with `delivered`.
   */
  private dropHeldFrame(delivered: boolean): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer)
      this.flushTimer = null
    }
    this.pendingBuffer = null
    this.lastSendTimeMs = 0
    answer(this.takeHeldFrameCallers(), delivered)
  }

  // --- Resending the held look, shared by the network senders ---

  /**
   * Resend the last frame after this long with nothing sent. 0 = no resends. A resend fires only
   * after a full interval with nothing sent, so resends and new frames together stay within the
   * max output rate.
   */
  protected refreshIntervalMs: number = 0
  private refreshTimer: ReturnType<typeof setTimeout> | null = null

  /**
   * Arms the resend of this frame for one refresh interval from now, replacing any earlier one.
   * The frame is copied because the publisher reuses and mutates its buffer in place.
   */
  protected scheduleRefresh(universeBuffer: Record<number, number>): void {
    this.cancelRefresh()
    if (this.refreshIntervalMs <= 0) {
      return
    }
    const frame = { ...universeBuffer }
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null
      void this.send(frame)
    }, this.refreshIntervalMs)
  }

  /** Drop a pending resend. A sender cancels it before closing its connection. */
  protected cancelRefresh(): void {
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer)
      this.refreshTimer = null
    }
  }

  /**
   * Wraps a failed send as a {@link SenderError}. A send the network refused, one to a far end it
   * cannot reach, or one whose destination name did not resolve is marked as a failed send, which
   * the manager counts against the sender's failing run and logs once for the whole run.
   */
  protected toSenderError(err: unknown, senderId: SenderId): SenderError {
    const errObj =
      err && typeof err === 'object' ? (err as { code?: string; syscall?: string }) : null
    const failedSend =
      errObj !== null &&
      (errObj.code === 'EHOSTUNREACH' ||
        errObj.code === 'EHOSTDOWN' ||
        errObj.code === 'ENETUNREACH' ||
        errObj.code === 'ETIMEDOUT' ||
        errObj.syscall === 'send' ||
        errObj.syscall === 'getaddrinfo')
    return new SenderError(err, {
      senderId,
      failedSend,
      code: errObj && 'code' in errObj ? String(errObj.code) : undefined,
    })
  }
}
