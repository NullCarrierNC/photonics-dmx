import { createLogger } from '../../../shared/logger'
import { CLOCK_RATE_MS_DEFAULT, clampClockRateMs } from '../../../shared/clockRate'
import { monotonicNowMs } from '../../../shared/time'
const log = createLogger('Clock')

/** A tick whose callbacks run longer than this multiple of the interval is flagged as an overrun. */
const OVERRUN_FACTOR = 2

/**
 * Lag beyond this many tick intervals counts as a stall rather than jitter: the clock resyncs to the
 * wall clock and drops the missed deadlines instead of firing one tick per missed interval at zero
 * delay. A multiple rather than a fixed millisecond value because the interval is user-configurable
 * (1-50 ms), so a flat bound would be twitchy at one end and useless at the other. Five intervals
 * is 50ms at the default rate, well clear of ordinary GC and event-loop jitter.
 */
const MAX_CATCHUP_TICKS = 5

/**
 * What a sequencer or rig chain needs from its clock, so the headless simulator's virtual time and
 * a test's hand-driven clock can stand in for the real one.
 */
export interface ClockSource {
  getIntervalMs(): number
  onTick(callback: (deltaTime: number) => void): void
  offTick(callback: (deltaTime: number) => void): void
  start(): void
  stop(): void
  isActive(): boolean
  getCurrentTimeMs(): number
  getAbsoluteTimeMs(): number
  getTickCount(): number
  destroy(): void
}

/**
 * @class Clock
 * @description Centralized timing source for the lighting sequencer system.
 *
 * Uses a self-correcting setTimeout loop instead of setInterval to reduce
 * cumulative drift and jitter.
 */
export class Clock implements ClockSource {
  private timeoutId: NodeJS.Timeout | null = null
  private startTime: number
  private lastUpdateTime: number
  private nextTargetTime: number = 0
  private updateCallbacks: Array<(deltaTime: number) => void> = []
  private isRunning: boolean = false
  private tickCount: number = 0
  private intervalMs: number
  /** True while a run of overrunning ticks is in progress, so we warn once per episode not per tick. */
  private overrunActive: boolean = false
  /** True while the clock is resyncing after a stall, so we warn once per episode not per tick. */
  private resyncActive: boolean = false
  /**
   * Gap between the last two ticks. Debt accumulated across many ticks and one long gap both push
   * drift past the resync threshold, but only the second is a stall, so this is what the warning
   * keys off rather than the drift that triggered the resync.
   */
  private lastTickGapMs: number = 0
  /** Set once the coarse-timer notice has been logged, so it reports per clock rather than per resync. */
  private reportedCoarseTimer: boolean = false
  /** Subscribers currently throwing, so a persistent fault reports once rather than per tick. */
  private faultedCallbacks: Set<(deltaTime: number) => void> = new Set()

  constructor(intervalMs: number = CLOCK_RATE_MS_DEFAULT) {
    // Math.min/max propagate NaN, and a NaN interval makes setTimeout fire on its 1ms floor, so the
    // clock free-runs at roughly 840Hz and the overrun watchdog (a `>` against NaN) never reports it.
    // The interval comes from the clockRate preference, so a non-finite value has to land somewhere.
    const requested = Number.isFinite(intervalMs) ? intervalMs : CLOCK_RATE_MS_DEFAULT
    this.intervalMs = clampClockRateMs(requested)
    this.startTime = this.getCurrentTime()
    this.lastUpdateTime = this.startTime
  }

  /** Milliseconds between frames, which is the finest change anything downstream can show. */
  getIntervalMs(): number {
    return this.intervalMs
  }

  /**
   * Register a callback to be called on each timing update
   * @param callback Function to call with delta time in milliseconds
   */
  onTick(callback: (deltaTime: number) => void): void {
    this.updateCallbacks.push(callback)
  }

  /**
   * Unregister a previously registered callback
   * @param callback The callback to remove
   */
  offTick(callback: (deltaTime: number) => void): void {
    const index = this.updateCallbacks.indexOf(callback)
    if (index > -1) {
      this.updateCallbacks.splice(index, 1)
    }
    this.faultedCallbacks.delete(callback)
  }

  /**
   * Start the timing system
   */
  start(): void {
    if (this.isRunning) return

    this.isRunning = true
    // The target holds the ideal time of the last tick, so the first lands one interval out.
    this.nextTargetTime = this.getCurrentTime()
    this.scheduleNext()
  }

  /**
   * Stop the timing system
   */
  stop(): void {
    if (!this.isRunning) return

    this.isRunning = false
    if (this.timeoutId !== null) {
      clearTimeout(this.timeoutId)
      this.timeoutId = null
    }
  }

  /**
   * Schedule the next tick with drift correction.
   *
   * Small lag is repaid by shortening the next delay. Lag past {@link MAX_CATCHUP_TICKS} intervals
   * is a stall (machine asleep, a long GC pause, the host under load) and is resynced instead: the
   * missed deadlines are dropped rather than fired back-to-back at zero delay. Every tick runs the
   * whole pipeline synchronously, so replaying a stall's worth of them costs one redundant pass per
   * missed interval and starves the event loop while it drains. The lights want to be current, not
   * to work through the past. Resyncing onto `now` (not `now + intervalMs`) keeps the steady-state
   * invariant that `nextTargetTime` after its increment is the ideal time of the tick that just ran.
   */
  private scheduleNext(): void {
    if (!this.isRunning) return

    const now = this.getCurrentTime()
    let drift = now - this.nextTargetTime
    const threshold = this.intervalMs * MAX_CATCHUP_TICKS
    if (drift > threshold) {
      const missed = Math.max(1, Math.round(drift / this.intervalMs))
      this.nextTargetTime = now
      drift = 0
      // Drift past the threshold has two causes and they warrant different reporting. One long gap
      // between ticks is a stall (machine asleep, a long GC) and is worth a warning. Many small
      // gaps are a timer whose resolution is coarser than the interval, which on some platforms is
      // every tick, so warning per resync would be a constant stream. Dropping the debt is right
      // either way, since the sequencer reads the clock rather than counting ticks.
      if (this.lastTickGapMs > threshold) {
        if (!this.resyncActive) {
          this.resyncActive = true
          log.warn(
            `Clock stalled for ${Math.round(this.lastTickGapMs)}ms, dropped ${missed} missed ticks and resynced.`,
          )
        }
      } else if (!this.reportedCoarseTimer) {
        this.reportedCoarseTimer = true
        log.info(
          `Timer resolution is coarser than the ${this.intervalMs}ms tick interval (gaps around ${Math.round(this.lastTickGapMs)}ms), so the clock runs at the rate the platform can deliver.`,
        )
      }
    } else {
      this.resyncActive = false
    }
    const delay = Math.max(0, this.intervalMs - drift)

    this.timeoutId = setTimeout(() => {
      this.timeoutId = null
      this.nextTargetTime += this.intervalMs
      this.update()
      this.scheduleNext()
    }, delay)
  }

  /**
   * Check if the timing system is currently running
   */
  isActive(): boolean {
    return this.isRunning
  }

  /**
   * Get the current time in milliseconds since the clock started
   */
  getCurrentTimeMs(): number {
    return this.getCurrentTime() - this.startTime
  }

  /**
   * Get the current absolute time in milliseconds
   */
  getAbsoluteTimeMs(): number {
    return this.getCurrentTime()
  }

  /**
   * Get the current tick count (useful for testing)
   */
  getTickCount(): number {
    return this.tickCount
  }

  /**
   * Internal method to get current time with fallback for test environments
   */
  private getCurrentTime(): number {
    const perfTime = monotonicNowMs()
    // A clock that reads 0 (a test that stubs it) falls back to the tick count
    if (perfTime === 0) {
      return this.tickCount
    }
    return perfTime
  }

  /**
   * Internal update method that notifies all registered callbacks
   */
  private update(): void {
    this.tickCount++
    const currentTime = this.getCurrentTime()
    const deltaTime = currentTime - this.lastUpdateTime
    this.lastUpdateTime = currentTime
    this.lastTickGapMs = deltaTime

    // Watchdog: the callbacks run synchronously inside the timer handler, so a slow tick directly
    // delays the next one and can stutter output. Measure the callback pass and warn once when an
    // overrun episode starts, staying quiet until a clean tick so a sustained stall logs once.
    const tickStart = monotonicNowMs()

    // Notify all registered callbacks. A subscriber that throws is isolated so the rest of the
    // pipeline still runs, and reported once per fault rather than on every tick: at the default
    // rate an unlatched log writes a hundred lines a second for as long as the fault lasts. The
    // list is copied first, so a subscriber that unregisters during the pass cannot shift it.
    Array.from(this.updateCallbacks).forEach((callback) => {
      try {
        callback(deltaTime)
        this.faultedCallbacks.delete(callback)
      } catch (error) {
        if (!this.faultedCallbacks.has(callback)) {
          this.faultedCallbacks.add(callback)
          log.error('Error in timing update callback:', error)
        }
      }
    })

    const tickDurationMs = monotonicNowMs() - tickStart
    if (tickDurationMs > this.intervalMs * OVERRUN_FACTOR) {
      if (!this.overrunActive) {
        this.overrunActive = true
        log.warn(
          `Tick callbacks took ${tickDurationMs.toFixed(1)}ms, over the ${this.intervalMs}ms interval. Output may stutter.`,
        )
      }
    } else {
      this.overrunActive = false
    }
  }

  /**
   * Clean up all resources
   */
  destroy(): void {
    this.stop()
    this.updateCallbacks.length = 0
  }
}
