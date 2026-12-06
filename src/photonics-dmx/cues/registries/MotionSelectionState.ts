import type { MotionGroupSelectionMode } from '../types/nodeCueTypes'
import { HeldSelection } from './HeldSelection'
import { GroupWeights } from './groupWeightRoll'
import type { CueGroupWeights } from '../../../shared/cueGroupWeights'
import { SongLock } from './SongLock'

/** One motion program, as the song lock holds it. */
interface MotionPick {
  groupId: string
  cueId: string
}

/** Minimal group shape for motion random selection (YARG and Audio cue groups). */
export interface MotionCueGroupView<TCue> {
  motionCues?: Map<string, TCue>
}

/**
 * Shared motion-program selection: mode, per-song lock, enabled pool, disabled ids, random pick by
 * group weight with default-group fallback.
 * Used by CueRegistry and AudioCueRegistry.
 */
export class MotionSelectionState<TCue> {
  private motionSelectionMode: MotionGroupSelectionMode = 'perCueChange'
  /** The once-per-song lock, holding the live song to one motion program once a pick seeds it */
  private readonly songLock = new SongLock<MotionPick>()
  private readonly enabledMotionGroups = new Set<string>()
  private readonly disabledMotionCues = new Map<string, Set<string>>()

  /**
   * Whether each motion group that is not registered is enabled, restored when the id registers
   * with motion programs, so a library that fails to build, or fails at launch, and later loads
   * keeps the state the user gave it.
   */
  private readonly heldEnabled = new HeldSelection<boolean>()

  /** Each motion group's weight in the random pick, which a reset keeps */
  private readonly groupWeights = new GroupWeights()

  reset(): void {
    this.disabledMotionCues.clear()
    this.motionSelectionMode = 'perCueChange'
    this.songLock.songEnded()
    this.enabledMotionGroups.clear()
    this.heldEnabled.clear()
  }

  /**
   * A group registered with motion programs takes back the enabled state held for it. Any other is
   * enabled when no motion group is enabled yet.
   */
  onRegisterGroup(groupId: string, motionCount: number): void {
    const held = this.heldEnabled.take(groupId)
    if (motionCount === 0) return
    if (held ?? this.enabledMotionGroups.size === 0) {
      this.enabledMotionGroups.add(groupId)
    }
  }

  /**
   * A group rebuilt under its id keeps its enabled state while it has motion programs. One that
   * gains them registers as a motion group, and one that loses them leaves as one.
   */
  onReplaceGroup(groupId: string, previousMotionCount: number, motionCount: number): void {
    if (previousMotionCount > 0 && motionCount > 0) return
    if (previousMotionCount > 0) {
      this.onUnregisterGroup(groupId, previousMotionCount)
    } else {
      this.onRegisterGroup(groupId, motionCount)
    }
  }

  onUnregisterGroup(groupId: string, motionCount: number): void {
    if (motionCount > 0) {
      this.heldEnabled.hold(groupId, this.enabledMotionGroups.has(groupId))
    }
    this.enabledMotionGroups.delete(groupId)
    this.songLock.forget((pick) => pick.groupId === groupId)
  }

  /** Move the enabled state held for a group that left to the id it registers under next. */
  renameHeld(fromId: string, toId: string): void {
    this.heldEnabled.move(fromId, toId)
  }

  /** A switch to once per song while a song is live locks that song at once. */
  setMotionSelectionMode(mode: MotionGroupSelectionMode): void {
    this.motionSelectionMode = mode
    if (mode === 'perCueChange' || mode === 'none') {
      this.songLock.release()
    } else if (mode === 'oncePerSong') {
      this.songLock.engageMidSong()
    }
  }

  getMotionSelectionMode(): MotionGroupSelectionMode {
    return this.motionSelectionMode
  }

  onMotionSongStart(): void {
    this.songLock.songStarted(this.motionSelectionMode === 'oncePerSong')
  }

  onMotionSongEnd(): void {
    this.songLock.songEnded()
  }

  getRandomMotionCue(
    getGroup: (groupId: string) => MotionCueGroupView<TCue> | undefined,
    defaultGroupId: string | null,
  ): TCue | null {
    if (this.motionSelectionMode === 'none') {
      return null
    }

    const locked = this.songLock.held
    if (locked !== null) {
      const cue = getGroup(locked.groupId)?.motionCues?.get(locked.cueId)
      if (cue && !this.isMotionCueDisabled(locked.groupId, locked.cueId)) {
        return cue
      }
    }

    const picked = this.pickRandomMotionCue(getGroup, defaultGroupId)
    if (!picked) {
      return null
    }
    this.songLock.seed({ groupId: picked.groupId, cueId: picked.cueId })

    return picked.cue
  }

  /** Set each motion group's weight in the random pick, used from the next pick. */
  setGroupWeights(weights: Readonly<CueGroupWeights>): void {
    this.groupWeights.set(weights)
  }

  /** The program running now, whoever picked it, or null while no motion runs. */
  notePlaying(pick: MotionPick | null): void {
    this.songLock.notePlaying(pick)
  }

  private pickRandomMotionCue(
    getGroup: (groupId: string) => MotionCueGroupView<TCue> | undefined,
    defaultGroupId: string | null,
  ): { groupId: string; cueId: string; cue: TCue } | null {
    const candidateGroups: string[] = []
    for (const groupId of this.enabledMotionGroups) {
      const group = getGroup(groupId)
      const motionMap = group?.motionCues
      if (!motionMap || motionMap.size === 0) {
        continue
      }
      const availableIds = Array.from(motionMap.keys()).filter(
        (id) => !this.isMotionCueDisabled(groupId, id),
      )
      if (availableIds.length > 0) {
        candidateGroups.push(groupId)
      }
    }

    if (candidateGroups.length === 0) {
      if (defaultGroupId) {
        const group = getGroup(defaultGroupId)
        const motionMap = group?.motionCues
        if (motionMap && motionMap.size > 0) {
          const availableIds = Array.from(motionMap.keys()).filter(
            (id) => !this.isMotionCueDisabled(defaultGroupId, id),
          )
          if (availableIds.length > 0) {
            const randomCueId = availableIds[Math.floor(Math.random() * availableIds.length)]
            return {
              groupId: defaultGroupId,
              cueId: randomCueId,
              cue: motionMap.get(randomCueId)!,
            }
          }
        }
      }
      return null
    }

    const randomGroupId = this.groupWeights.pick(candidateGroups)!.groupId
    const group = getGroup(randomGroupId)!
    const motionMap = group.motionCues!
    const availableIds = Array.from(motionMap.keys()).filter(
      (id) => !this.isMotionCueDisabled(randomGroupId, id),
    )
    const randomCueId = availableIds[Math.floor(Math.random() * availableIds.length)]
    return { groupId: randomGroupId, cueId: randomCueId, cue: motionMap.get(randomCueId)! }
  }

  setDisabledMotionCues(map: Record<string, string[]>): void {
    this.disabledMotionCues.clear()
    for (const [groupId, cueIds] of Object.entries(map)) {
      this.disabledMotionCues.set(groupId, new Set(cueIds))
    }
    this.songLock.forget((pick) => this.isMotionCueDisabled(pick.groupId, pick.cueId))
  }

  isMotionCueDisabled(groupId: string, cueId: string): boolean {
    return this.disabledMotionCues.get(groupId)?.has(cueId) ?? false
  }

  setEnabledMotionGroups(groupIds: string[], groupsHasMotion: (groupId: string) => boolean): void {
    this.enabledMotionGroups.clear()
    for (const id of groupIds) {
      if (groupsHasMotion(id)) {
        this.enabledMotionGroups.add(id)
      }
    }
    this.songLock.forget((pick) => !this.enabledMotionGroups.has(pick.groupId))
  }

  /**
   * Hold the stored selection for each known motion group `groupsHasMotion` does not hold, so one
   * that registers later is enabled only when the stored enabled ids include it.
   */
  holdStoredMotionGroups(
    enabledIds: readonly string[],
    knownIds: readonly string[],
    groupsHasMotion: (groupId: string) => boolean,
  ): void {
    this.heldEnabled.holdStored(enabledIds, knownIds, groupsHasMotion, (enabled) => enabled)
  }

  getEnabledMotionGroups(): string[] {
    return Array.from(this.enabledMotionGroups)
  }

  getRegisteredMotionGroupIds(
    groups: Iterable<{ id: string; motionCues?: Map<string, unknown> }>,
  ): string[] {
    const ids: string[] = []
    for (const g of groups) {
      if ((g.motionCues?.size ?? 0) > 0) {
        ids.push(g.id)
      }
    }
    return ids
  }

  enableMotionGroup(groupId: string, groupsHasMotion: (groupId: string) => boolean): void {
    if (groupsHasMotion(groupId)) {
      this.enabledMotionGroups.add(groupId)
    }
  }
}
