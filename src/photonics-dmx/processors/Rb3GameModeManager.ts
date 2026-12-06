import { pickRandom } from '../helpers/utils'
import { DwellTimer, type DwellSchedulePayload } from './dwellTimer'

/** Countdown state pushed to the renderer for the RB3 primary-cue countdown display. */
export type Rb3GameModeSchedulePayload = DwellSchedulePayload

/** A switch-timer range in seconds, read each time its countdown is drawn. */
type RangeSec = () => { min: number; max: number }

/** What the game mode manager reads its pool and timing from, and calls on a switch. */
interface Rb3GameModeOptions {
  getPrimaryGroupPool: () => string[]
  /** The lighting rotation range. Omitted, the primary group is held for the whole song. */
  getLightingRangeSec?: RangeSec
  /** The motion re-roll range. Omitted, motion is never re-rolled. */
  getMotionRangeSec?: RangeSec
  onSwitchDue: () => void
  /**
   * Read live on every tick and Light-1 edge: false is the RB3 lighting domain's `oncePerSong`
   * mode, where `start()` still picks a group but no lighting switch is armed or fired and no
   * countdown is shown. Reading it live means a change mid-song takes effect without a restart. It
   * gates the lighting timer only, so motion keeps re-rolling whatever it returns. Omitted, true.
   */
  getRotationEnabled?: () => boolean
  /** Picks the primary group from a pool, by the RB3 lighting group weights. Omitted, at random. */
  pickGroup?: (pool: string[]) => string | undefined
}

/**
 * Drives RB3 "game mode" primary-cue rotation and motion re-rolls. RB3E sends no cue-change signal,
 * so each runs on its own {@link DwellTimer}: a dwell drawn from that timer's [min, max] second
 * range arms a pending switch once it elapses, and the switch fires on the next StageKit Light-1
 * (led-1) edge. The lighting timer rotates the primary cue GROUP, since RB3 has a single cueType,
 * and is the countdown the renderer shows. The motion timer re-rolls motion via `onSwitchDue`, where
 * the handler owns the probability and min-hold gated re-pick. {@link AudioGameModeManager} runs
 * the same timer on beats and cue types.
 */
export class Rb3GameModeManager {
  private started = false
  private primaryGroupId = ''
  private readonly lighting = new DwellTimer()
  private readonly motion = new DwellTimer()
  /** Whether rotation was off when its gate was last read. */
  private lightingPinned = false
  private onPrimaryCueChange: ((groupId: string | null) => void) | null = null
  private readonly getPrimaryGroupPool: () => string[]
  private readonly getLightingRangeSec: RangeSec | undefined
  private readonly getMotionRangeSec: RangeSec | undefined
  private readonly onSwitchDue: () => void
  private readonly getRotationEnabled: () => boolean
  private readonly pickGroup: (pool: string[]) => string | undefined

  constructor(options: Rb3GameModeOptions) {
    this.getPrimaryGroupPool = options.getPrimaryGroupPool
    this.getLightingRangeSec = options.getLightingRangeSec
    this.getMotionRangeSec = options.getMotionRangeSec
    this.onSwitchDue = options.onSwitchDue
    this.getRotationEnabled = options.getRotationEnabled ?? (() => true)
    this.pickGroup = options.pickGroup ?? pickRandom
  }

  public setOnPrimaryCueChange(cb: ((groupId: string | null) => void) | null): void {
    this.onPrimaryCueChange = cb
  }

  /** The lighting rotation countdown. The motion timer is not shown. */
  public setOnScheduleChange(cb: ((info: Rb3GameModeSchedulePayload) => void) | null): void {
    this.lighting.setOnChange(cb)
  }

  public getActivePrimaryGroupId(): string {
    return this.primaryGroupId
  }

  /** Begin scheduling (call on song start): pick an initial primary group and arm both countdowns. */
  public start(): void {
    this.started = true
    this.lighting.clearPending()
    this.motion.clearPending()
    this.primaryGroupId = this.pickGroup(this.getPrimaryGroupPool()) ?? ''
    this.scheduleLighting()
    this.scheduleMotion()
    this.lightingPinned = !this.getRotationEnabled()
    this.onPrimaryCueChange?.(this.primaryGroupId || null)
    this.emitSchedule()
  }

  /** Stop scheduling (call on song end). Clears the renderer countdown. */
  public stop(): void {
    this.started = false
    this.lighting.clearPending()
    this.motion.clearPending()
    this.lighting.emitCleared()
  }

  /** Run on the ~30 Hz keepalive tick: arm each pending switch once its countdown has elapsed. */
  public tick(): void {
    if (!this.started) return
    if (this.lightingRotatesNow() && this.lighting.isScheduled) {
      this.lighting.armIfElapsed()
    }
    if (this.motion.isScheduled) {
      this.motion.armIfElapsed()
    }
  }

  /**
   * Read the rotation gate. Pinning the group drops a pending lighting switch and clears the
   * countdown, and un-pinning it starts a whole fresh lighting dwell, so a switch never fires on a
   * deadline that ran out while the group was pinned. The motion timer is not touched.
   */
  private lightingRotatesNow(): boolean {
    const rotates = this.getRotationEnabled()
    if (!rotates && !this.lightingPinned) {
      this.lighting.clearPending()
      this.lighting.emitCleared()
    } else if (rotates && this.lightingPinned) {
      this.scheduleLighting()
      this.lighting.emit()
    }
    this.lightingPinned = !rotates
    return rotates
  }

  /**
   * Run on any Light-1 (led-1 / led-1-off) edge: fire each timer whose countdown has elapsed. A due
   * lighting switch rotates the primary group and re-arms the lighting timer, and a due motion
   * switch re-arms the motion timer and re-rolls motion. Edges before a deadline are ignored, and
   * the lighting switch never fires while rotation is off. When both are due on one edge the
   * emission order is primary change (only when the group actually changes), then schedule, then
   * motion re-roll, matching the audio flow.
   */
  public notifyLight1Edge(): void {
    if (!this.started) return
    if (this.lightingRotatesNow() && this.lighting.isPending) {
      this.lighting.clearPending()
      const changed = this.switchToNextGroup()
      this.scheduleLighting()
      if (changed) {
        this.onPrimaryCueChange?.(this.primaryGroupId || null)
      }
      this.lighting.emit()
    }
    if (this.motion.isPending) {
      this.motion.clearPending()
      this.scheduleMotion()
      this.onSwitchDue()
    }
  }

  /**
   * Re-validate the active primary group against the current pool WITHOUT restarting a still-valid
   * run (e.g. after the user toggles enabled groups). Leaves a still-eligible group and its timer
   * running, and only re-picks and reschedules the lighting timer when the active group left the
   * pool. The motion timer keeps its countdown either way.
   */
  public ensureValidPrimary(): void {
    if (!this.started) return
    const pool = this.getPrimaryGroupPool()
    if (this.primaryGroupId !== '' && pool.includes(this.primaryGroupId)) {
      this.emitSchedule()
      return
    }
    this.primaryGroupId = this.pickGroup(pool) ?? ''
    this.lighting.clearPending()
    this.scheduleLighting()
    this.onPrimaryCueChange?.(this.primaryGroupId || null)
    this.emitSchedule()
  }

  /** Advance to a different primary group (avoid-repeat). Returns whether the group actually changed. */
  private switchToNextGroup(): boolean {
    const prev = this.primaryGroupId
    const pool = this.getPrimaryGroupPool()
    if (pool.length === 0) return false
    const next = this.pickGroup(pool.filter((id) => id !== this.primaryGroupId))
    if (next !== undefined) {
      this.primaryGroupId = next
    } else if (!pool.includes(this.primaryGroupId)) {
      this.primaryGroupId = pool[0]!
    }
    return this.primaryGroupId !== prev
  }

  /** Tell the renderer the countdown, or that there is none while the group is pinned. */
  private emitSchedule(): void {
    if (this.lightingPinned) {
      this.lighting.emitCleared()
    } else {
      this.lighting.emit()
    }
  }

  private scheduleLighting(): void {
    if (!this.getLightingRangeSec) return
    const { min, max } = this.getLightingRangeSec()
    this.lighting.schedule(min, max)
  }

  private scheduleMotion(): void {
    if (!this.getMotionRangeSec) return
    const { min, max } = this.getMotionRangeSec()
    this.motion.schedule(min, max)
  }
}
