import type { CueGroupWeights } from '../../shared/cueGroupWeights'
import type { PreferredCueEntry } from '../../photonics-dmx/cues/registries/preferredCueRoll'
import type { CueActiveRef } from '../../services/configuration/cueDomainTypes'

export interface ReconciledCueGroups {
  /** Group ids to persist as enabled: the stored selection plus groups never seen before. */
  enabled: string[]
  /** The enabled ids registered now, which are the ones applied to the registry. */
  active: string[]
  /** Every group ever registered, to persist as the new known-groups baseline. */
  known: string[]
}

/**
 * Reconcile a cue domain's stored enabled/known group ids against the registry's currently
 * registered ids: auto-enable any group never seen before (registered but absent from the known
 * set), and keep the selection for a known group that is not registered now. A group whose file
 * failed to load keeps the state the user gave it for when it loads again, and only registered ids
 * are applied. An enabled id that was never a known group is dropped.
 */
export function reconcileEnabledGroups(
  storedEnabled: string[] | undefined,
  storedKnown: string[] | undefined,
  registeredIds: string[],
): ReconciledCueGroups {
  const storedKnownIds = storedKnown ?? []
  const knownBefore = new Set(storedKnownIds)
  const registered = new Set(registeredIds)
  const newGroups = registeredIds.filter((id) => !knownBefore.has(id))
  // Keep stored order and de-duplicate: a stored id that is also "new" (e.g. it slipped out of a
  // stale knownGroups) must not appear twice in the persisted/applied set.
  const enabled: string[] = []
  const seen = new Set<string>()
  for (const id of [...(storedEnabled ?? []), ...newGroups]) {
    if ((registered.has(id) || knownBefore.has(id)) && !seen.has(id)) {
      seen.add(id)
      enabled.push(id)
    }
  }
  return {
    enabled,
    active: enabled.filter((id) => registered.has(id)),
    known: [...storedKnownIds, ...newGroups],
  }
}

/**
 * Carry a stored selection over a group id change: `toId` takes the place and the enabled state of
 * `fromId` in the known and enabled ids. Returns null when `fromId` is not a known group.
 */
export function renameStoredGroup(
  storedEnabled: string[] | undefined,
  storedKnown: string[] | undefined,
  fromId: string,
  toId: string,
): { enabled: string[]; known: string[] } | null {
  const known = storedKnown ?? []
  if (!known.includes(fromId)) {
    return null
  }
  const enabledIds = storedEnabled ?? []
  const wasEnabled = enabledIds.includes(fromId)
  const renamed = (ids: string[]): string[] => [
    ...new Set(ids.map((id) => (id === fromId ? toId : id))),
  ]
  return {
    enabled: renamed(wasEnabled ? enabledIds : enabledIds.filter((id) => id !== toId)),
    known: renamed(known),
  }
}

/**
 * Carry stored group weights over a group id change: `toId` takes the weight of `fromId`. Returns
 * null when `fromId` has no weight.
 */
export function renameGroupWeights(
  weights: Readonly<CueGroupWeights> | undefined,
  fromId: string,
  toId: string,
): CueGroupWeights | null {
  if (weights === undefined || !Object.hasOwn(weights, fromId)) {
    return null
  }
  const renamed: CueGroupWeights = { ...weights, [toId]: weights[fromId] }
  delete renamed[fromId]
  return renamed
}

/**
 * Carry a group's disabled cues over a group id change. Returns null when `fromId` has no entry,
 * or when `toId` already has one of its own, which is kept as it is.
 */
export function renameDisabledCues(
  disabled: Readonly<Record<string, string[]>>,
  fromId: string,
  toId: string,
): Record<string, string[]> | null {
  if (!Object.hasOwn(disabled, fromId) || Object.hasOwn(disabled, toId)) {
    return null
  }
  const renamed: Record<string, string[]> = { ...disabled, [toId]: [...disabled[fromId]] }
  delete renamed[fromId]
  return renamed
}

/**
 * Carry the Preferred Cue List entries naming `fromId` over to `toId`, in place. An entry whose cue
 * type already has a `toId` entry stays as it is, so the list keeps one entry per cue type and
 * group. Returns null when no entry moves.
 */
export function renamePreferredCueList(
  entries: readonly PreferredCueEntry[] | undefined,
  fromId: string,
  toId: string,
): PreferredCueEntry[] | null {
  if (entries === undefined) {
    return null
  }
  const takenByToId = new Set(entries.filter((e) => e.groupId === toId).map((e) => e.cueType))
  let moved = false
  const renamed = entries.map((entry) => {
    if (entry.groupId !== fromId || takenByToId.has(entry.cueType)) {
      return entry
    }
    moved = true
    return { ...entry, groupId: toId }
  })
  return moved ? renamed : null
}

/** Carry a manual motion pick in `fromId` over to `toId`. Null when it names another group. */
export function renameActiveCueRef(
  ref: CueActiveRef | null | undefined,
  fromId: string,
  toId: string,
): CueActiveRef | null {
  return ref?.groupId === fromId ? { ...ref, groupId: toId } : null
}

/** Order-sensitive equality of two id lists, so every domain's "already matches stored, do not
 *  persist" check stays identical. */
export function sameIds(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) {
    return false
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      return false
    }
  }
  return true
}
