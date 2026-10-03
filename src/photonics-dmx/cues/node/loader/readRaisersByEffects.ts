/**
 * Reads what a parsed cue file's raisers pass by the effects they raise, as those effects are now.
 * An effect can change after a cue file is saved, so a load builds from this reading and never
 * writes it back.
 */
import type { EffectDefinition, NodeCueFile, NodeCueMode } from '../../types/nodeCueTypes'
import { LOCATION_OPTIONS } from '../../../types'
import { CONFIG_LIGHT_ARRAY_GROUPS } from '../../../constants/nodeConstants'
import { isPlainObject as isObject } from '../../../../shared/plainObject'
import { parameterRules } from '../cueValueRules'
import { validateCueFileForMode } from '../schema/validation'
import { NAME_FIELDS, labelOf, lowerToTopCueLayer, topCueLayerNote } from './migrateOlderNodeFile'

type JsonObject = Record<string, unknown>

/** The effect a cue's reference names, by effect file group id and effect id. */
export type EffectLookup = (effectFileId: string, effectId: string) => EffectDefinition | undefined

/** A cue's effect raisers. */
function raisersOf(cue: JsonObject): JsonObject[] {
  const raisers = isObject(cue.nodes) ? cue.nodes.effectRaisers : undefined
  return Array.isArray(raisers) ? raisers.filter(isObject) : []
}

/** The effect `raiser` raises, found through the cue's reference to it. */
function raisedEffect(
  cue: JsonObject,
  raiser: JsonObject,
  effects: EffectLookup,
): EffectDefinition | undefined {
  const references = Array.isArray(cue.effects) ? cue.effects.filter(isObject) : []
  const reference = references.find((ref) => ref.effectId === raiser.effectId)
  return reference &&
    typeof reference.effectFileId === 'string' &&
    typeof raiser.effectId === 'string'
    ? effects(reference.effectFileId, raiser.effectId)
    : undefined
}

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
function heldGroups(name: string, graphs: readonly JsonObject[]): string[] | null {
  const groups = new Set<string>()
  let written = false
  for (const graph of graphs) {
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

/** The declared variables a cue reads, its own before the group's it shadows. */
function variablesOf(file: JsonObject, cue: JsonObject): JsonObject[] {
  const own = Array.isArray(cue.variables) ? cue.variables.filter(isObject) : []
  const group = isObject(file.group) ? file.group.variables : undefined
  return [...own, ...(Array.isArray(group) ? group.filter(isObject) : [])]
}

/**
 * Builds up to v0.7.0 shipped raisers passing a light-array variable to an effect parameter that
 * names the groups its actions target, which reads the lights as text naming no group. The raiser
 * reads as passing the names of the groups the variable's lights come from, where every write of
 * it says.
 */
function nameRaisedLightArrayGroups(file: JsonObject, effects: EffectLookup): string | null {
  const cues = Array.isArray(file.cues) ? file.cues.filter(isObject) : []
  const changed: string[] = []
  for (const cue of cues) {
    const variables = variablesOf(file, cue)
    for (const raiser of raisersOf(cue)) {
      const effect = raisedEffect(cue, raiser, effects)
      if (!effect || !isObject(raiser.parameterValues)) continue
      const effectActions = effect.nodes?.actions ?? []
      for (const [key, source] of Object.entries(raiser.parameterValues)) {
        if (!isObject(source) || source.source !== 'variable') continue
        const variable = variables.find((v) => v.name === source.name)
        const parameter = effect.variables?.find((v) => v.isParameter && v.name === key)
        if (variable?.type !== 'light-array' || !parameter || parameter.type === 'light-array') {
          continue
        }
        if (!parameterRules(parameter, effectActions).includes('groups')) continue
        // A group variable is shared by every cue in the file, so any of them may write it.
        const writers = variable.scope === 'cue' ? [cue] : cues
        const groups = heldGroups(String(source.name), writers)
        if (!groups) continue
        raiser.parameterValues[key] = { source: 'literal', value: groups.join(',') }
        changed.push(
          `${labelOf(cue)} raiser '${String(raiser.id)}' ${key} reads '${groups.join(',')}'`,
        )
      }
    }
  }
  return changed.length > 0
    ? `A light array passed where an effect takes group names reads as the names of its groups: ${changed.join(', ')}.`
    : null
}

/**
 * A raiser's literal above the top layer a cue draws on, for a parameter that feeds an action's
 * layer in the effect it raises, reads as that layer. Builds up to v0.7.0 shipped their strobes
 * passing 255.
 */
function raiseOnTopCueLayer(file: JsonObject, effects: EffectLookup): string | null {
  const values = new Set<number>()
  const changed = new Set<string>()
  const cues = Array.isArray(file.cues) ? file.cues.filter(isObject) : []
  for (const cue of cues) {
    for (const raiser of raisersOf(cue)) {
      const effect = raisedEffect(cue, raiser, effects)
      if (!effect || !isObject(raiser.parameterValues)) continue
      for (const [key, source] of Object.entries(raiser.parameterValues)) {
        const parameter = effect.variables?.find((v) => v.isParameter && v.name === key)
        if (
          !parameter ||
          !parameterRules(parameter, effect.nodes?.actions ?? []).includes('layer')
        ) {
          continue
        }
        const held = lowerToTopCueLayer(source)
        if (held === null) continue
        values.add(held)
        changed.add(labelOf(cue))
      }
    }
  }
  if (changed.size === 0) return null
  return topCueLayerNote(values, `passed to an effect in ${[...changed].join(', ')}`, 'reads')
}

/**
 * Rewrites what a parsed cue file's raisers pass, in place, as the effects they raise read it now.
 * Returns a note for each kind of value read differently.
 */
export function readRaisersByEffects(file: unknown, effects: EffectLookup): string[] {
  if (!isObject(file)) return []
  const notes = [nameRaisedLightArrayGroups(file, effects), raiseOnTopCueLayer(file, effects)]
  return notes.filter((note): note is string => note !== null)
}

/**
 * The cue file a group builds from: `file` itself, or a copy of it with its raisers read by the
 * effects as they are now. Returns a note for each kind of value read differently.
 */
export function readCueFileRaisers(
  mode: NodeCueMode,
  file: NodeCueFile,
  effects: EffectLookup,
): { file: NodeCueFile; notes: string[] } {
  const copy: unknown = JSON.parse(JSON.stringify(file))
  const notes = readRaisersByEffects(copy, effects)
  if (notes.length === 0) return { file, notes }
  const validation = validateCueFileForMode(mode, copy)
  if (!validation.valid) throw new Error(validation.errors.join(', '))
  return { file: validation.data, notes }
}
