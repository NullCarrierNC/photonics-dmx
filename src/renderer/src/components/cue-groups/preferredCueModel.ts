import type { PreferredCueEntry } from '../../../../shared/ipcTypes'
import { PREFERRED_CUE_TOTAL_MAX } from '../../../../shared/preferredCueList'

/** The least the Preferred Cue List needs to know about a group. */
export interface PreferredCueGroup {
  id: string
  name: string
  cueTypes?: string[]
}

/** The group state an entry is checked against. */
export interface PreferredCueContext {
  groups: PreferredCueGroup[]
  enabled: string[]
  disabled: Record<string, string[]>
}

/** Whether an entry takes part in the roll, and if not, why it is skipped. */
export type PreferredEntryStatus = 'live' | 'missing-group' | 'group-off' | 'cue-off'

/** Whether a group is enabled and serves the cue type. */
function serves(group: PreferredCueGroup, cueType: string, context: PreferredCueContext): boolean {
  return (
    context.enabled.includes(group.id) &&
    (group.cueTypes ?? []).includes(cueType) &&
    !(context.disabled[group.id] ?? []).includes(cueType)
  )
}

export function entryStatus(
  entry: PreferredCueEntry,
  context: PreferredCueContext,
): PreferredEntryStatus {
  const group = context.groups.find((g) => g.id === entry.groupId)
  if (!group) return 'missing-group'
  if (!context.enabled.includes(group.id)) return 'group-off'
  return serves(group, entry.cueType, context) ? 'live' : 'cue-off'
}

/** The entries under each cue type, cue types in name order and entries in list order. */
export function groupCuesByType(
  entries: readonly PreferredCueEntry[],
): [string, PreferredCueEntry[]][] {
  const byType = new Map<string, PreferredCueEntry[]>()
  for (const entry of entries) {
    byType.set(entry.cueType, [...(byType.get(entry.cueType) ?? []), entry])
  }
  return [...byType.entries()].sort(([a], [b]) => a.localeCompare(b))
}

/** What is left of a cue type's 100 percent for another entry. */
export function headroomFor(entries: readonly PreferredCueEntry[], cueType: string): number {
  const used = entries.filter((e) => e.cueType === cueType).reduce((sum, e) => sum + e.percent, 0)
  return Math.max(0, PREFERRED_CUE_TOTAL_MAX - used)
}

/** The cue types an enabled group serves, in name order. */
export function addableCueTypes(context: PreferredCueContext): string[] {
  const types = new Set<string>()
  for (const group of context.groups) {
    for (const cueType of group.cueTypes ?? []) {
      if (serves(group, cueType, context)) types.add(cueType)
    }
  }
  return [...types].sort((a, b) => a.localeCompare(b))
}

/** The enabled groups serving a cue type that the list does not hold yet, in name order. */
export function addableGroups(
  cueType: string,
  context: PreferredCueContext,
  entries: readonly PreferredCueEntry[],
): PreferredCueGroup[] {
  return context.groups
    .filter((group) => serves(group, cueType, context))
    .filter((group) => !entries.some((e) => e.cueType === cueType && e.groupId === group.id))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
}
