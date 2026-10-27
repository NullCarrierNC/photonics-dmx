import { CueType, isStarPowerCueType, isStrobeCueType, runsOverLook } from '../types/cueTypes'
import { INetCue, CueStyle } from '../interfaces/INetCue'
import type { LightingCueGroupCatalog } from './CueGroupCatalog'
import { keepsSelection } from './cueHoldRule'
import { PreferredCueList, type PreferredCueEntry } from './preferredCueRoll'
import { GroupWeights } from './groupWeightRoll'
import type { CueGroupWeights } from '../../../shared/cueGroupWeights'
import { SongLock } from './SongLock'
import { createLogger } from '../../../shared/logger'
import { monotonicNowMs } from '../../../shared/time'
import { CUE_CONSISTENCY_WINDOW_MS_DEFAULT } from '../../../shared/cueConsistencyWindow'

const log = createLogger('CueSelectionPolicy')

/**
 * The CueHandler slot a resolved cue plays in. Strobe cue types and star power each run in a slot
 * of their own beside the primary look and the secondary overlay, whatever their style.
 */
export type CueSlot = 'primary' | 'secondary' | 'strobe' | 'star-power'

/**
 * Interface for cue state updates sent to frontend
 */
export interface CueStateUpdate {
  cueType: CueType
  groupId: string
  isFallback: boolean
  cueStyle: 'primary' | 'secondary'
  /** The CueHandler slot the cue plays in. */
  slot: CueSlot
  counter: number
  limit: number
}

/**
 * Selection state for one cue slot. Each slot is tracked separately so a run of one does not
 * restart another's counter or end its hold. `limit` is reported with each cue-state update.
 */
interface CueRoleState {
  readonly limit: number
  lastCueName: string | null
  lastCueGroup: string | null
  lastIsFallback: boolean
  counter: number
}

function newCueRoleState(limit: number): CueRoleState {
  return {
    limit,
    lastCueName: null,
    lastCueGroup: null,
    lastIsFallback: false,
    counter: 0,
  }
}

function styleOf(cue: INetCue): 'primary' | 'secondary' {
  return cue.style === CueStyle.Primary ? 'primary' : 'secondary'
}

/** The CueHandler slot `cue` plays in when resolved for `cueType`. */
function slotFor(cueType: CueType, cue: INetCue): CueSlot {
  if (isStrobeCueType(cueType)) return 'strobe'
  if (isStarPowerCueType(cueType)) return 'star-power'
  return cue.style === CueStyle.Primary ? 'primary' : 'secondary'
}

function resetCueRoleState(role: CueRoleState): void {
  role.lastCueName = null
  role.lastCueGroup = null
  role.lastIsFallback = false
  role.counter = 0
}

/**
 * A group chosen for a cue type. `isFallback` marks the default group serving a cue no active group
 * has, and `lastResort` a group weighted 0 that won only because no group above 0 has the cue.
 */
interface GroupSelection {
  groupId: string
  isFallback: boolean
  lastResort: boolean
}

/**
 * The slot state and the last pick per cue type for one kind of dispatch. Live and simulated
 * dispatches each keep their own, so a preview or a cue test never decides what a song plays.
 */
interface SelectionRecord {
  /** Last called cue and source group per slot, with the consecutive-call counter for that slot */
  readonly roles: Record<CueSlot, CueRoleState>
  readonly lastExecutionTime: Map<CueType, number>
  readonly lastGroupSelection: Map<CueType, GroupSelection>
}

function newSelectionRecord(): SelectionRecord {
  return {
    roles: {
      'primary': newCueRoleState(100),
      'secondary': newCueRoleState(50),
      'strobe': newCueRoleState(50),
      'star-power': newCueRoleState(50),
    },
    lastExecutionTime: new Map(),
    lastGroupSelection: new Map(),
  }
}

function forgetCueType(record: SelectionRecord, cueType: CueType): void {
  record.lastExecutionTime.delete(cueType)
  record.lastGroupSelection.delete(cueType)
}

/**
 * Where a resolved selection came from: 'stagekit' is an explicit priority override, 'locked' is
 * the once-per-song group, 'consistent' is the group pinned inside the consistency window,
 * 'preferred' is a fresh pick won by a Preferred Cue List entry, 'random' is a fresh roll, and
 * 'direct' is a caller-chosen group (simulation, RB3 preferredCueGroup).
 */
type SelectionSource = 'stagekit' | 'locked' | 'consistent' | 'preferred' | 'random' | 'direct'

/** A validated selection ready to be recorded against a role. */
interface RoleSelection extends GroupSelection {
  cue: INetCue
  source: SelectionSource
}

/** Snapshot of one role's last selection, for debug reporting. */
export interface RoleDebugInfo {
  name: string | null
  group: string | null
  counter: number
  isFallback: boolean
}

/** One consistency-tracked cue, as reported by getConsistencyStatus. */
export interface TrackedCueStatus {
  cueType: CueType
  lastExecutionTime: number
  lastGroupId: string
  timeSinceLastExecution: number
  isWithinWindow: boolean
}

/**
 * The lighting-cue selection policy behind CueRegistry: stage kit priority, the once-per-song lock,
 * the consistency window, the Preferred Cue List, a random pick by group weight with default-group
 * fallback,
 * per-slot counters reported with each resolution, and the cue-state updates emitted to the
 * frontend. Candidate validation is answered by the injected catalog, and this class owns every
 * piece of mutable selection state.
 */
export class CueSelectionPolicy {
  /** What live dispatches have picked, which the song lock, expiry and every report read */
  private readonly live = newSelectionRecord()
  /** What simulated dispatches have picked */
  private readonly simulated = newSelectionRecord()
  private readonly records = [this.live, this.simulated] as const

  /** Reuse window for a cue called again after another cue */
  private cueConsistencyWindow: number = CUE_CONSISTENCY_WINDOW_MS_DEFAULT
  /** The group each expired live cue type held, which its next live pick avoids. */
  private readonly expiredGroups = new Map<CueType, string>()

  /** Cue group selection mode: withinSong = can change during song; oncePerSong = one group for all cues in the song */
  private cueGroupSelectionMode: 'oncePerSong' | 'withinSong' = 'withinSong'
  /** The once-per-song lock, holding the live song to one group once its first live cue seeds it */
  private readonly songLock = new SongLock<string>()

  /** Rolled before the random pick on a fresh pick */
  private readonly preferredCues = new PreferredCueList()

  /** Each group's weight in the random pick */
  private readonly groupWeights = new GroupWeights()

  /** Current stage kit priority preference */
  private stageKitPriority: 'prefer-for-tracked' | 'random' | 'never' = 'prefer-for-tracked'

  /** Last cueType logged as missing, so a repeatedly-queried missing cue (e.g. an unregistered RB3
   *  slot at ~30 Hz) is logged once rather than every call. Cleared on a successful resolution. */
  private lastMissingCue: CueType | null = null

  /** Optional callback for sending cue state updates to frontend */
  private cueStateUpdateCallback: ((state: CueStateUpdate) => void) | null = null

  constructor(private readonly catalog: LightingCueGroupCatalog) {}

  /** Set callback for sending cue state updates to frontend. */
  public setStateUpdateCallback(callback: (state: CueStateUpdate) => void): void {
    this.cueStateUpdateCallback = callback
  }

  /**
   * Reset every piece of selection state except the consistency window, the Preferred Cue List and
   * the group weights, which survive a registry reset.
   */
  public reset(): void {
    this.resetRoleState()
    this.stageKitPriority = 'prefer-for-tracked'
    this.songLock.songEnded()
    this.lastMissingCue = null
    this.clearConsistencyTracking()
  }

  /**
   * Select a cue implementation for the given cue type.
   *
   * Priority order: the stage kit group when priority applies, then the once-per-song lock or the
   * consistency window, then the Preferred Cue List roll, then a random pick over active groups by
   * group weight with the default group as fallback. A simulated pick holds and records against the
   * simulated record only, and leaves the song lock and cue expiry to live picks.
   *
   * @param cueType The type of cue to get
   * @param trackMode The track mode ('tracked', 'autogen', or 'simulated')
   * @returns The cue implementation or null if not found
   */
  public selectCue(
    cueType: CueType,
    trackMode: 'tracked' | 'autogen' | 'simulated' = 'tracked',
  ): INetCue | null {
    const record = trackMode === 'simulated' ? this.simulated : this.live
    const expiredGroup = record === this.live ? this.expiredGroups.get(cueType) : undefined
    if (expiredGroup !== undefined) this.expiredGroups.delete(cueType)

    // When trackMode='tracked' and stageKitPriority='prefer-for-tracked', prefer the stage kit
    // group. When trackMode='simulated', ignore stage kit priority to allow testing all groups.
    // This serves tracked cues from the stage kit group directly and does not engage the
    // once-per-song group lock: with a single group serving the whole song there is no group
    // switching to constrain.
    const stageKitGroupId = this.catalog.getStageKitGroupId()
    if (
      trackMode === 'tracked' &&
      this.stageKitPriority === 'prefer-for-tracked' &&
      stageKitGroupId &&
      this.catalog.isActive(stageKitGroupId)
    ) {
      const cue = this.catalog.cueFrom(stageKitGroupId, cueType)
      if (cue) {
        return this.recordRoleSelection(record, cueType, {
          cue,
          groupId: stageKitGroupId,
          isFallback: false,
          lastResort: false,
          source: 'stagekit',
        })
      }
    }

    // The once-per-song lock (when seeded) labels the selection source for the whole song.
    const lockHolds = record === this.live && this.songLock.held !== null

    // Check consistency first before getting a new random selection. An expired cue picks afresh.
    const consistentSelection =
      expiredGroup === undefined ? this.shouldUseConsistentSelection(record, cueType) : null
    if (consistentSelection) {
      const cue = this.catalog.cueFrom(consistentSelection.groupId, cueType)
      if (cue) {
        return this.recordRoleSelection(record, cueType, {
          cue,
          groupId: consistentSelection.groupId,
          isFallback: consistentSelection.isFallback,
          lastResort: consistentSelection.lastResort,
          source: lockHolds ? 'locked' : 'consistent',
        })
      }
    }

    // No consistent selection available, so this is a fresh pick: the Preferred Cue List rolls
    // first, then a new random selection
    const isCandidate = (id: string): boolean =>
      id !== expiredGroup && this.catalog.isActive(id) && this.catalog.cueFrom(id, cueType) !== null
    const preferred = this.preferredCues.roll(cueType, isCandidate, Math.random)
    const selection = preferred
      ? { groupId: preferred, isFallback: false, lastResort: false }
      : this.getRandomCueFromActiveGroups(cueType, expiredGroup)
    if (!selection) {
      // Dedup consecutive identical misses: an always-active cue slot (RB3) with no cue registered
      // is queried ~30x/s, which would otherwise flood the log with the same error.
      if (this.lastMissingCue !== cueType) {
        log.error(`No implementation found for cue: ${cueType}`)
        this.lastMissingCue = cueType
      }
      return null
    }
    this.lastMissingCue = null

    const cue = this.catalog.cueFrom(selection.groupId, cueType)!

    // The song's group comes from its first live lighting cue. A strobe, star power and the
    // automatic Fallback cue ship in few groups, a fallback selection landed on the default group
    // only because no active group implements the cue type, and a last-resort pick landed on a
    // group weighted 0 only because no group above 0 has the cue, so none of them says which
    // group the song should play.
    if (
      record === this.live &&
      this.songLock.held === null &&
      !selection.isFallback &&
      !selection.lastResort &&
      !runsOverLook(cueType) &&
      cueType !== CueType.Fallback
    ) {
      this.songLock.seed(selection.groupId)
    }

    return this.recordRoleSelection(record, cueType, {
      cue,
      groupId: selection.groupId,
      isFallback: selection.isFallback,
      lastResort: selection.lastResort,
      source: preferred ? 'preferred' : 'random',
    })
  }

  /**
   * Select from a specific group (deterministic, for simulation and callers that rotate groups
   * themselves, e.g. RB3 preferredCueGroup). Falls back to the default group when the requested
   * group cannot serve the cue. The resolution is recorded against the record `trackMode` names,
   * so counters, cue-state updates and getCueState stay accurate.
   */
  public selectFromGroup(
    cueType: CueType,
    groupId: string,
    trackMode: 'tracked' | 'autogen' | 'simulated' = 'tracked',
  ): INetCue | null {
    const record = trackMode === 'simulated' ? this.simulated : this.live
    const cue = this.catalog.cueFrom(groupId, cueType)
    if (cue) {
      return this.recordRoleSelection(record, cueType, {
        cue,
        groupId,
        isFallback: false,
        lastResort: false,
        source: 'direct',
      })
    }

    const defaultGroupId = this.catalog.getDefaultGroupId()
    if (defaultGroupId) {
      const fallback = this.catalog.cueFrom(defaultGroupId, cueType)
      if (fallback) {
        return this.recordRoleSelection(record, cueType, {
          cue: fallback,
          groupId: defaultGroupId,
          isFallback: true,
          lastResort: false,
          source: 'direct',
        })
      }
    }
    return null
  }

  /**
   * Set how long a cue called again after another cue reuses the group it last got. A held cue
   * keeps its group whatever the window. It starts at {@link CUE_CONSISTENCY_WINDOW_MS_DEFAULT}.
   * @param windowMs The consistency window in milliseconds
   */
  public setCueConsistencyWindow(windowMs: number): void {
    this.cueConsistencyWindow = Math.max(0, windowMs)
    log.info(`Cue consistency window set to ${this.cueConsistencyWindow}ms`)
  }

  public getCueConsistencyWindow(): number {
    return this.cueConsistencyWindow
  }

  /**
   * Set the Preferred Cue List. It applies from the next fresh pick, so a cue held or inside the
   * consistency window keeps its group.
   */
  public setPreferredCueList(entries: readonly PreferredCueEntry[]): void {
    this.preferredCues.set(entries)
  }

  /**
   * Set each group's weight in the random pick. It applies from the next fresh pick, so a cue held
   * or inside the consistency window keeps its group.
   */
  public setGroupWeights(weights: Readonly<CueGroupWeights>): void {
    this.groupWeights.set(weights)
  }

  /** One of the candidate groups by group weight, for a caller that rotates groups itself. */
  public pickGroup(candidates: readonly string[]): string | undefined {
    return this.groupWeights.pick(candidates)?.groupId
  }

  /**
   * Set the cue group selection mode (once per song vs within a song). A switch to once per song
   * while a song is live locks that song at once, dropping any expiry still waiting for its pick.
   */
  public setCueGroupSelectionMode(mode: 'oncePerSong' | 'withinSong'): void {
    this.cueGroupSelectionMode = mode
    if (mode === 'withinSong') {
      this.songLock.release()
    } else if (this.songLock.engageMidSong()) {
      this.expiredGroups.clear()
    }
  }

  public getCueGroupSelectionMode(): 'oncePerSong' | 'withinSong' {
    return this.cueGroupSelectionMode
  }

  /**
   * Notify that a song has started (e.g. Menu -> Gameplay). When mode is oncePerSong, locks group
   * selection for the song.
   */
  public onSongStart(): void {
    const oncePerSong = this.cueGroupSelectionMode === 'oncePerSong'
    if (oncePerSong) this.clearConsistencyTracking()
    this.songLock.songStarted(oncePerSong)
  }

  /** Notify that the current song has ended (left Gameplay). Clears the once-per-song lock. */
  public onSongEnd(): void {
    this.songLock.songEnded()
  }

  /** Set the stage kit priority preference, clearing consistency so it takes immediate effect. */
  public setStageKitPriority(preference: 'prefer-for-tracked' | 'random' | 'never'): void {
    const oldPriority = this.stageKitPriority
    this.stageKitPriority = preference
    log.info(`Stage kit priority changed from '${oldPriority}' to '${preference}'`)
    this.clearConsistencyTracking()
  }

  public getStageKitPriority(): 'prefer-for-tracked' | 'random' | 'never' {
    return this.stageKitPriority
  }

  /**
   * The cue type outlived its lifetime: its next pick is a fresh one that avoids the group it
   * holds, when another active group with a weight above 0 serves it. Once Per Song keeps the
   * song's group, and Stage Kit priority Prefer for tracked keeps a tracked song on the Stage Kit
   * group.
   */
  public expireSelection(cueType: CueType): void {
    const held = this.live.lastGroupSelection.get(cueType)
    if (this.cueGroupSelectionMode === 'oncePerSong' || !held) return
    this.expiredGroups.set(cueType, held.groupId)
  }

  /** Clear all consistency tracking data. */
  public clearConsistencyTracking(): void {
    for (const record of this.records) {
      record.lastExecutionTime.clear()
      record.lastGroupSelection.clear()
    }
    this.expiredGroups.clear()
  }

  /** Clear consistency tracking for a specific cue type. */
  public clearCueConsistencyTracking(cueType: CueType): void {
    for (const record of this.records) forgetCueType(record, cueType)
  }

  /** Clear consistency tracking for every cue pinned to the given group. */
  public clearGroupConsistencyTracking(groupId: string): void {
    for (const record of this.records) {
      for (const [cueType, selection] of record.lastGroupSelection.entries()) {
        if (selection.groupId === groupId) forgetCueType(record, cueType)
      }
    }
  }

  /**
   * A CueHandler slot stopped, which ends the hold on the cue type it played. Its next pick keeps
   * its group only inside the consistency window.
   */
  public slotStopped(slot: CueSlot): void {
    for (const record of this.records) resetCueRoleState(record.roles[slot])
  }

  /** Reset the cue selection counters and last selected groups. */
  public resetRoleState(): void {
    for (const record of this.records) {
      for (const role of Object.values(record.roles)) resetCueRoleState(role)
    }
  }

  /** Last live-selection snapshots for every slot, for debug reporting. */
  public roleSnapshots(): {
    lastPrimaryCue: RoleDebugInfo
    lastSecondaryCue: RoleDebugInfo
    lastStrobeCue: RoleDebugInfo
    lastStarPowerCue: RoleDebugInfo
  } {
    const snapshot = (role: CueRoleState): RoleDebugInfo => ({
      name: role.lastCueName,
      group: role.lastCueGroup,
      counter: role.counter,
      isFallback: role.lastIsFallback,
    })
    return {
      lastPrimaryCue: snapshot(this.live.roles.primary),
      lastSecondaryCue: snapshot(this.live.roles.secondary),
      lastStrobeCue: snapshot(this.live.roles.strobe),
      lastStarPowerCue: snapshot(this.live.roles['star-power']),
    }
  }

  /**
   * Get the current live state of a specific cue.
   * @returns The cue state or null if the cue cannot be resolved or was not its slot's last cue
   */
  public getCueState(cueType: CueType): CueStateUpdate | null {
    for (const slot of this.liveSlotsFor(cueType)) {
      const role = this.live.roles[slot]
      if (role.lastCueName !== cueType || role.lastCueGroup === null) continue
      const cue = this.catalog.cueFrom(role.lastCueGroup, cueType)
      if (!cue) continue
      return {
        cueType,
        groupId: role.lastCueGroup,
        isFallback: role.lastIsFallback,
        cueStyle: styleOf(cue),
        slot,
        counter: role.counter,
        limit: role.limit,
      }
    }
    return null
  }

  /**
   * The live slots a cue type can be playing in. That is the slot of the group its last live pick
   * came from, else the strobe slot for a strobe, the star power slot for star power, and the
   * primary then secondary slot otherwise.
   */
  private liveSlotsFor(cueType: CueType): CueSlot[] {
    const last = this.live.lastGroupSelection.get(cueType)
    const lastCue = last ? this.catalog.cueFrom(last.groupId, cueType) : null
    if (lastCue) return [slotFor(cueType, lastCue)]
    if (isStrobeCueType(cueType)) return ['strobe']
    if (isStarPowerCueType(cueType)) return ['star-power']
    return ['primary', 'secondary']
  }

  /** The current consistency status for debugging and monitoring. */
  public getConsistencyStatus(): { windowMs: number; trackedCues: TrackedCueStatus[] } {
    const now = monotonicNowMs()
    const trackedCues: TrackedCueStatus[] = []

    for (const [cueType, executionTime] of this.live.lastExecutionTime.entries()) {
      const lastSelection = this.live.lastGroupSelection.get(cueType)
      if (lastSelection) {
        const timeSinceLastExecution = now - executionTime
        trackedCues.push({
          cueType,
          lastExecutionTime: executionTime,
          lastGroupId: lastSelection.groupId,
          timeSinceLastExecution,
          isWithinWindow: this.withinConsistencyWindow(
            this.live,
            cueType,
            lastSelection.groupId,
            timeSinceLastExecution,
          ),
        })
      }
    }

    return { windowMs: this.cueConsistencyWindow, trackedCues }
  }

  /**
   * Check if a cue should use consistent group selection based on the consistency window.
   * @param record The record the pick holds against, the live one alone following the song lock
   * @param cueType The type of cue to check
   * @returns The group to keep if consistency should be maintained, null otherwise
   */
  private shouldUseConsistentSelection(
    record: SelectionRecord,
    cueType: CueType,
  ): GroupSelection | null {
    const now = monotonicNowMs()
    const lastExecutionTime = record.lastExecutionTime.get(cueType)
    const lastSelection = record.lastGroupSelection.get(cueType)

    // Once-per-song lock: use the single locked group for all live cues in the song
    const lockedGroupId = record === this.live ? this.songLock.held : null
    if (lockedGroupId !== null) {
      if (!this.catalog.hasGroup(lockedGroupId) || !this.catalog.isActive(lockedGroupId)) {
        this.songLock.forget((groupId) => groupId === lockedGroupId)
        return null
      }
      if (this.catalog.cueFrom(lockedGroupId, cueType)) {
        record.lastExecutionTime.set(cueType, now)
        return { groupId: lockedGroupId, isFallback: false, lastResort: false }
      }
      const defaultGroupId = this.catalog.getDefaultGroupId()
      if (defaultGroupId && this.catalog.cueFrom(defaultGroupId, cueType)) {
        record.lastExecutionTime.set(cueType, now)
        return { groupId: defaultGroupId, isFallback: true, lastResort: false }
      }
      return null
    }

    // If we have a previous selection and it's within the consistency window, validate it's still available
    if (
      lastExecutionTime &&
      lastSelection &&
      this.withinConsistencyWindow(record, cueType, lastSelection.groupId, now - lastExecutionTime)
    ) {
      if (this.catalog.cueFrom(lastSelection.groupId, cueType)) {
        if (lastSelection.isFallback) {
          // For fallback groups, ensure no active group has picked up this cue in the meantime.
          // If one has, use that instead of the fallback.
          if (this.catalog.getActiveGroupsImplementing(cueType).length > 0) {
            forgetCueType(record, cueType)
            return null
          }
        } else {
          // Non-fallback: require the cached group to still be active (e.g. not toggled off in DMX preview)
          if (!this.catalog.isActive(lastSelection.groupId)) {
            forgetCueType(record, cueType)
            return null
          }
        }

        // Update the execution time to prevent infinite loops
        record.lastExecutionTime.set(cueType, now)
        return lastSelection
      } else {
        // The group or cue is no longer available, clear the tracking
        forgetCueType(record, cueType)
        return null
      }
    }

    return null
  }

  /**
   * Whether a cue type called again keeps the group it last got, by {@link keepsSelection}. It is
   * held while it is still the cue type its slot is playing, however far apart its keepalives come.
   */
  private withinConsistencyWindow(
    record: SelectionRecord,
    cueType: CueType,
    groupId: string,
    sinceLastMs: number,
  ): boolean {
    const cue = this.catalog.cueFrom(groupId, cueType)
    const held = cue !== null && this.roleFor(record, cueType, cue).lastCueName === cueType
    return keepsSelection(held, sinceLastMs, this.cueConsistencyWindow)
  }

  /** The selection state for the CueHandler slot a cue plays in. */
  private roleFor(record: SelectionRecord, cueType: CueType, cue: INetCue): CueRoleState {
    return record.roles[slotFor(cueType, cue)]
  }

  /**
   * Record a validated selection against its slot in `record` and return the cue.
   *
   * This is the single accounting point for every resolution: the counter restarts whenever the
   * cue type or source group changes and increments otherwise, the last-cue fields always reflect
   * the selection just made, the state update is emitted to the frontend, and the selection is
   * recorded for consistency tracking.
   */
  private recordRoleSelection(
    record: SelectionRecord,
    cueType: CueType,
    selection: RoleSelection,
  ): INetCue {
    const slot = slotFor(cueType, selection.cue)
    const role = record.roles[slot]
    const isNewCue = role.lastCueName !== cueType
    const groupChanged = role.lastCueGroup !== selection.groupId
    role.counter = isNewCue || groupChanged ? 1 : role.counter + 1
    role.lastCueName = cueType
    role.lastCueGroup = selection.groupId
    role.lastIsFallback = selection.isFallback
    if (record === this.live && role === record.roles.primary) {
      // Only a cue this policy rolled names the song's group, as at song start, so a Stage Kit,
      // caller-chosen, fallback or last-resort pick leaves a mid-song lock to the next rolled
      // pick, one kept by the consistency window included.
      const rolled =
        selection.source !== 'stagekit' &&
        selection.source !== 'direct' &&
        !selection.isFallback &&
        !selection.lastResort &&
        cueType !== CueType.Fallback
      this.songLock.notePlaying(rolled ? selection.groupId : null)
      if (rolled && this.songLock.held === null) this.songLock.seed(selection.groupId)
    }

    if (this.cueStateUpdateCallback) {
      this.cueStateUpdateCallback({
        cueType,
        groupId: selection.groupId,
        isFallback: selection.isFallback,
        cueStyle: styleOf(selection.cue),
        slot,
        counter: role.counter,
        limit: role.limit,
      })
    }

    record.lastExecutionTime.set(cueType, monotonicNowMs())
    record.lastGroupSelection.set(cueType, {
      groupId: selection.groupId,
      isFallback: selection.isFallback,
      lastResort: selection.lastResort,
    })

    return selection.cue
  }

  /**
   * Select a group that has the specified cue type following the priority logic:
   * 1. Pick by group weight from the ACTIVE groups that have the requested cue
   * 2. If default is active, it's considered along with other active groups
   * 3. If default is NOT active, it's normally not considered
   * 4. But if no active group has the cue, use default as fallback (even if active)
   * @param cueType The type of cue to find
   * @param avoidGroupId A group to move away from. It keeps the cue while every other active
   * group with the cue is weighted 0.
   * @returns The group picked, or null if not found
   */
  private getRandomCueFromActiveGroups(
    cueType: CueType,
    avoidGroupId?: string,
  ): GroupSelection | null {
    const implementing = this.catalog.getActiveGroupsImplementing(cueType)
    let availableGroups = implementing
    if (avoidGroupId !== undefined && implementing.includes(avoidGroupId)) {
      const others = implementing.filter(
        (id) => id !== avoidGroupId && this.groupWeights.weightOf(id) > 0,
      )
      availableGroups = others.length > 0 ? others : [avoidGroupId]
    }

    const picked = this.groupWeights.pick(
      availableGroups,
      Math.random,
      this.catalog.getActiveGroups(),
    )
    if (picked !== undefined) {
      return { ...picked, isFallback: false }
    }

    // Step 4: No active groups have it, try default as fallback (regardless of whether it's active)
    const defaultGroupId = this.catalog.getDefaultGroupId()
    if (defaultGroupId && this.catalog.cueFrom(defaultGroupId, cueType)) {
      return { groupId: defaultGroupId, isFallback: true, lastResort: false }
    }

    return null
  }
}
