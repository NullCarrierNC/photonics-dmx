/**
 * The stored shape of a Preferred Cue List, read by main's validator, the prefs load repair and the
 * settings panel alike.
 */
import { isPlainObject } from './plainObject'
import type { PreferredCueEntry } from '../photonics-dmx/cues/registries/preferredCueRoll'

/** The most a cue type's entries can add up to, in percent. */
export const PREFERRED_CUE_TOTAL_MAX = 100

function isPreferredCueEntry(value: unknown): value is PreferredCueEntry {
  return (
    isPlainObject(value) &&
    typeof value.cueType === 'string' &&
    value.cueType !== '' &&
    typeof value.groupId === 'string' &&
    value.groupId !== '' &&
    typeof value.percent === 'number' &&
    Number.isInteger(value.percent) &&
    value.percent >= 0 &&
    value.percent <= PREFERRED_CUE_TOTAL_MAX
  )
}

/**
 * The entries of a list that can be kept, in order: well formed, one per cue type and group, and
 * inside their cue type's total. Null when the value is not an array.
 */
export function keptPreferredCueEntries(value: unknown): PreferredCueEntry[] | null {
  if (!Array.isArray(value)) return null
  const kept: PreferredCueEntry[] = []
  const seen = new Set<string>()
  const totals = new Map<string, number>()
  for (const entry of value) {
    if (!isPreferredCueEntry(entry)) continue
    const key = `${entry.cueType}\u0000${entry.groupId}`
    const total = (totals.get(entry.cueType) ?? 0) + entry.percent
    if (seen.has(key) || total > PREFERRED_CUE_TOTAL_MAX) continue
    seen.add(key)
    totals.set(entry.cueType, total)
    kept.push({ cueType: entry.cueType, groupId: entry.groupId, percent: entry.percent })
  }
  return kept
}
