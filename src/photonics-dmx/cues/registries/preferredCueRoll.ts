/**
 * One Preferred Cue List entry: the group to favour for a cue type and the chance it wins a pick.
 */
export interface PreferredCueEntry {
  cueType: string
  groupId: string
  /** Whole percent, 0-100. A cue type's entries total 100 at most. */
  percent: number
}

/**
 * The preferred group for a fresh pick, or null to leave it to the normal random pick. One roll
 * covers every entry: each candidate entry owns the next `percent` of the 0-100 range in list
 * order, and the rest of the range goes to the normal pick. An entry whose group cannot serve the
 * cue gives its share to the normal pick. With no candidate entry, randomFn is not called.
 */
function rollPreferredGroup(
  entries: readonly Pick<PreferredCueEntry, 'groupId' | 'percent'>[],
  isCandidate: (groupId: string) => boolean,
  randomFn: () => number,
): string | null {
  const live = entries.filter((entry) => entry.percent > 0 && isCandidate(entry.groupId))
  if (live.length === 0) return null
  const roll = randomFn() * 100
  let upper = 0
  for (const entry of live) {
    upper += entry.percent
    if (roll < upper) return entry.groupId
  }
  return null
}

/** A domain's Preferred Cue List, keyed by cue type for selection lookups. */
export class PreferredCueList {
  private byType = new Map<string, PreferredCueEntry[]>()

  /** Replace the list. Entries keep their list order within a cue type. */
  set(entries: readonly PreferredCueEntry[]): void {
    this.byType = new Map()
    for (const entry of entries) {
      const list = this.byType.get(entry.cueType)
      if (list) list.push(entry)
      else this.byType.set(entry.cueType, [entry])
    }
  }

  /** The preferred group for a fresh pick of this cue type, as {@link rollPreferredGroup}. */
  roll(
    cueType: string,
    isCandidate: (groupId: string) => boolean,
    randomFn: () => number,
  ): string | null {
    const entries = this.byType.get(cueType)
    return entries ? rollPreferredGroup(entries, isCandidate, randomFn) : null
  }
}
