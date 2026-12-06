/**
 * The stored shape of a cue domain's group weights, read by main's validator, the prefs load repair
 * and the settings panel alike.
 */
import { isPlainObject } from './plainObject'

/** The highest weight a group can take. */
export const CUE_GROUP_WEIGHT_MAX = 100

/** The weight of a group with none stored, unless the group has its own default below. */
const CUE_GROUP_WEIGHT_DEFAULT = 50

/** Groups whose weight with none stored differs from the shared default, keyed by group id. */
const GROUP_WEIGHT_DEFAULTS: ReadonlyMap<string, number> = new Map([
  ['yarg-stagekit', 60],
  ['stage-kit-alt-1', 60],
])

/** A group's weight when none is stored. */
export function defaultCueGroupWeight(groupId: string): number {
  return GROUP_WEIGHT_DEFAULTS.get(groupId) ?? CUE_GROUP_WEIGHT_DEFAULT
}

/** Each group's weight in a domain's random picks, keyed by group id. */
export type CueGroupWeights = Record<string, number>

function isCueGroupWeight(groupId: string, weight: unknown): weight is number {
  return (
    groupId !== '' &&
    typeof weight === 'number' &&
    Number.isInteger(weight) &&
    weight >= 0 &&
    weight <= CUE_GROUP_WEIGHT_MAX
  )
}

/** Whether a value is a set of weights: whole numbers from 0 to 100 keyed by group id. */
export function isCueGroupWeights(value: unknown): value is CueGroupWeights {
  return (
    isPlainObject(value) &&
    Object.entries(value).every(([groupId, weight]) => isCueGroupWeight(groupId, weight))
  )
}

/** The weights of a stored value that can be kept, or null when it is not an object. */
export function keptCueGroupWeights(value: unknown): CueGroupWeights | null {
  if (!isPlainObject(value)) return null
  return Object.fromEntries(
    Object.entries(value).filter((entry): entry is [string, number] =>
      isCueGroupWeight(entry[0], entry[1]),
    ),
  )
}

/** A group's weight, its default when none is stored. Only an own entry of `weights` counts. */
export function cueGroupWeightOf(weights: Readonly<CueGroupWeights>, groupId: string): number {
  return Object.hasOwn(weights, groupId) ? weights[groupId] : defaultCueGroupWeight(groupId)
}
