import type { MotionGroupSelectionMode } from '../types/nodeCueTypes'

/** Minimal group shape for motion random selection (YARG and Audio cue groups). */
export interface MotionCueGroupView<TCue> {
  motionCues?: Map<string, TCue>
}

/**
 * Shared motion-program selection: mode, per-song lock, enabled pool, disabled ids, random pick with default-group fallback.
 * Used by CueRegistry and AudioCueRegistry.
 */
export class MotionSelectionState<TCue> {
  private motionSelectionMode: MotionGroupSelectionMode = 'perCueChange'
  private motionLockSelectionsForSong = false
  private motionLockedGroupId: string | null = null
  private motionLockedCueId: string | null = null
  private readonly enabledMotionGroups = new Set<string>()
  private readonly disabledMotionCues = new Map<string, Set<string>>()

  /**
   * Whether each group with motion programs was enabled when it was unregistered, restored if the
   * same id registers again, so a library that fails to build and loads again keeps the state the
   * user gave it.
   */
  private readonly unregisteredEnabled = new Map<string, boolean>()

  reset(): void {
    this.disabledMotionCues.clear()
    this.motionSelectionMode = 'perCueChange'
    this.motionLockSelectionsForSong = false
    this.motionLockedGroupId = null
    this.motionLockedCueId = null
    this.enabledMotionGroups.clear()
    this.unregisteredEnabled.clear()
  }

  /**
   * A group registered with motion programs takes back the enabled state it had when it was
   * unregistered. A new one is enabled when no motion group is enabled yet.
   */
  onRegisterGroup(groupId: string, motionCount: number): void {
    const wasEnabled = this.unregisteredEnabled.get(groupId)
    this.unregisteredEnabled.delete(groupId)
    if (motionCount === 0) return
    if (wasEnabled ?? this.enabledMotionGroups.size === 0) {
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
      this.unregisteredEnabled.set(groupId, this.enabledMotionGroups.has(groupId))
    }
    this.enabledMotionGroups.delete(groupId)
    if (this.motionLockedGroupId === groupId) {
      this.motionLockedGroupId = null
      this.motionLockedCueId = null
    }
  }

  /** Move the enabled state held for a group that left to the id it registers under next. */
  renameHeld(fromId: string, toId: string): void {
    const held = this.unregisteredEnabled.get(fromId)
    if (held === undefined) return
    this.unregisteredEnabled.delete(fromId)
    this.unregisteredEnabled.set(toId, held)
  }

  setMotionSelectionMode(mode: MotionGroupSelectionMode): void {
    this.motionSelectionMode = mode
    if (mode === 'perCueChange' || mode === 'none') {
      this.motionLockSelectionsForSong = false
      this.motionLockedGroupId = null
      this.motionLockedCueId = null
    }
  }

  getMotionSelectionMode(): MotionGroupSelectionMode {
    return this.motionSelectionMode
  }

  onMotionSongStart(): void {
    if (this.motionSelectionMode === 'oncePerSong') {
      this.motionLockSelectionsForSong = true
      this.motionLockedGroupId = null
      this.motionLockedCueId = null
    }
  }

  onMotionSongEnd(): void {
    this.motionLockSelectionsForSong = false
    this.motionLockedGroupId = null
    this.motionLockedCueId = null
  }

  getRandomMotionCue(
    getGroup: (groupId: string) => MotionCueGroupView<TCue> | undefined,
    defaultGroupId: string | null,
  ): TCue | null {
    if (this.motionSelectionMode === 'none') {
      return null
    }

    if (
      this.motionSelectionMode === 'oncePerSong' &&
      this.motionLockSelectionsForSong &&
      this.motionLockedGroupId !== null &&
      this.motionLockedCueId !== null
    ) {
      const group = getGroup(this.motionLockedGroupId)
      const cue = group?.motionCues?.get(this.motionLockedCueId)
      if (cue && !this.isMotionCueDisabled(this.motionLockedGroupId, this.motionLockedCueId)) {
        return cue
      }
    }

    const picked = this.pickRandomMotionCue(getGroup, defaultGroupId)
    if (!picked) {
      return null
    }

    if (this.motionSelectionMode === 'oncePerSong' && this.motionLockSelectionsForSong) {
      this.motionLockedGroupId = picked.groupId
      this.motionLockedCueId = picked.cueId
    }

    return picked.cue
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

    const randomGroupId = candidateGroups[Math.floor(Math.random() * candidateGroups.length)]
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
    if (
      this.motionLockedGroupId &&
      this.motionLockedCueId &&
      this.isMotionCueDisabled(this.motionLockedGroupId, this.motionLockedCueId)
    ) {
      this.motionLockedGroupId = null
      this.motionLockedCueId = null
    }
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
    if (this.motionLockedGroupId && !this.enabledMotionGroups.has(this.motionLockedGroupId)) {
      this.motionLockedGroupId = null
      this.motionLockedCueId = null
    }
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
