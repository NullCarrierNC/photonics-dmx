/**
 * The rig groups a light-array variable's lights come from, read from the cue graphs that write
 * it. A cue load and the cue editor both read a raiser's light array as group names this way.
 */
import { LOCATION_OPTIONS } from '../../../types'
import { CONFIG_LIGHT_ARRAY_GROUPS } from '../../../constants/nodeConstants'
import { isPlainObject as isObject } from '../../../../shared/plainObject'
import { NAME_FIELDS } from '../loader/migrateOlderNodeFile'

type JsonObject = Record<string, unknown>

/** Logic node fields that read a variable without writing it. */
const READ_ONLY_NAME_FIELDS: ReadonlySet<string> = new Set(['sourceVariable'])

/** Whether a logic node can write variable `name`. */
function writesVariable(node: JsonObject, name: string): boolean {
  const named = NAME_FIELDS.some(
    (field) => !READ_ONLY_NAME_FIELDS.has(field) && node[field] === name,
  )
  const assigned =
    Array.isArray(node.assignments) &&
    node.assignments.some((assignment) => isObject(assignment) && assignment.varName === name)
  return named || assigned
}

/**
 * The groups every light of light-array variable `name` comes from, when each node in `graphs` that
 * writes it reads a whole-group array of the rig configuration. Null when any other node writes it,
 * or none does.
 */
function heldGroups(name: string, graphs: readonly unknown[]): string[] | null {
  const groups = new Set<string>()
  let written = false
  for (const graph of graphs.filter(isObject)) {
    const logic = isObject(graph.nodes) ? graph.nodes.logic : undefined
    for (const node of Array.isArray(logic) ? logic.filter(isObject) : []) {
      if (!writesVariable(node, name)) continue
      const held =
        node.logicType === 'config-data' && typeof node.dataProperty === 'string'
          ? CONFIG_LIGHT_ARRAY_GROUPS.get(node.dataProperty)
          : undefined
      if (!held) return null
      held.forEach((group) => groups.add(group))
      written = true
    }
  }
  return written ? LOCATION_OPTIONS.filter((group) => groups.has(group)) : null
}

/**
 * The groups light-array variable `name` holds, read from `cue` for a cue variable and from every
 * cue in `cues` for a group variable, which any of them may write. Null when they cannot be read.
 */
export function lightArrayVariableGroups(
  name: string,
  scope: unknown,
  cue: unknown,
  cues: readonly unknown[],
): string[] | null {
  return heldGroups(name, scope === 'cue' ? [cue] : cues)
}
