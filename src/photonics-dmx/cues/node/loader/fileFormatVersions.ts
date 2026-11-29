/**
 * The steps that bring a parsed cue or effect file from the file format version it was written
 * under to the one this build writes. Each step reads one version and leaves the file on the rules
 * of the next, so a file runs every step from its own version up. A file of a newer version than
 * this build writes is refused, never rewritten.
 */
import { NODE_FILE_VERSION } from '../../types/nodeCueTypes'
import { actionsOf, graphsOf, isObject, labelOf, type JsonObject } from './nodeFileGraphs'
import { isOlderReleaseFile } from './olderReleaseFiles'
import type { NodeFileKind } from './shippedNodeFiles'

/** What a step reads beside the file. */
export interface FormatStepRules {
  /** The kind of file, a cue file or an effect file. */
  kind: NodeFileKind
}

/** One step of the chain, from the version it reads to the next. */
export interface FormatStep {
  /** The file format version this step reads. */
  from: number
  /** Rewrites a file in place onto the next version's rules, with one note per kind of change. */
  apply(file: JsonObject, rules: FormatStepRules): string[]
}

/** Whether a value source is a literal number at or below `ceiling`. */
const isLiteralAtOrBelow = (source: unknown, ceiling: number): boolean =>
  isObject(source) &&
  source.source === 'literal' &&
  typeof source.value === 'number' &&
  source.value <= ceiling

/** `value` with transparent read as black, as a colour name or in a list of them. */
function transparentAsBlack(value: unknown): unknown {
  if (value === 'transparent') return 'black'
  return Array.isArray(value) && value.includes('transparent')
    ? value.map((name) => (name === 'transparent' ? 'black' : name))
    : value
}

const logicNodesOf = (nodes: JsonObject): JsonObject[] =>
  Array.isArray(nodes.logic) ? nodes.logic.filter(isObject) : []

/** Reads transparent as black in a literal value source. Returns whether it held one. */
function blackenLiteral(source: unknown): boolean {
  if (!isObject(source) || source.source !== 'literal') return false
  const value = transparentAsBlack(source.value)
  if (value === source.value) return false
  source.value = value
  return true
}

/** Reads transparent as black in each declaration's initial value. Returns whether one held it. */
function blackenInitialValues(declarations: unknown): boolean {
  let changed = false
  for (const declaration of Array.isArray(declarations) ? declarations.filter(isObject) : []) {
    const value = transparentAsBlack(declaration.initialValue)
    if (value === declaration.initialValue) continue
    declaration.initialValue = value
    changed = true
  }
  return changed
}

/** Reads transparent as black in a random node's choice lists. Returns whether one held it. */
function blackenChoices(node: JsonObject): boolean {
  let changed = false
  const rolls = Array.isArray(node.rolls) ? node.rolls.filter(isObject) : []
  for (const roll of [node, ...rolls]) {
    const choices = transparentAsBlack(roll.choices)
    if (choices === roll.choices) continue
    roll.choices = choices
    changed = true
  }
  return changed
}

/**
 * The value sources a graph's variable and indexed variable nodes set, its colour lists and its
 * raiser parameters.
 */
function colourValueSources(nodes: JsonObject): unknown[] {
  const sources: unknown[] = []
  for (const node of logicNodesOf(nodes)) {
    if (node.logicType === 'variable') {
      sources.push(node.value)
      const assignments = Array.isArray(node.assignments) ? node.assignments : []
      for (const assignment of assignments.filter(isObject)) sources.push(assignment.value)
    } else if (node.logicType === 'indexed-variable') {
      sources.push(node.value)
    } else if (node.logicType === 'color-from-index') {
      sources.push(node.colors)
    }
  }
  for (const raiser of Array.isArray(nodes.effectRaisers) ? nodes.effectRaisers : []) {
    if (isObject(raiser) && isObject(raiser.parameterValues)) {
      sources.push(...Object.values(raiser.parameterValues))
    }
  }
  return sources
}

/**
 * Format version 1 drew transparent as black wherever its name came from, so it reads as black in
 * a variable's initial value, a value a variable or indexed variable node sets, a colour list, a
 * random choice and an effect raiser parameter.
 */
function holdTransparentAsBlack(file: JsonObject, graphs: readonly JsonObject[]): string | null {
  const changed = new Set<string>()
  if (isObject(file.group) && blackenInitialValues(file.group.variables)) {
    changed.add(labelOf(file.group))
  }
  for (const graph of graphs) {
    const nodes = isObject(graph.nodes) ? graph.nodes : {}
    let held = blackenInitialValues(graph.variables)
    for (const source of colourValueSources(nodes)) {
      held = blackenLiteral(source) || held
    }
    for (const node of logicNodesOf(nodes)) {
      if (node.logicType === 'random') held = blackenChoices(node) || held
    }
    if (held) changed.add(labelOf(graph))
  }
  return changed.size > 0
    ? `Transparent through a variable, a colour list or an effect parameter in ${[...changed].join(', ')} now reads black, as it did in older versions.`
    : null
}

/**
 * Format version 1 drew a literal transparent at its opacity, which is black, so one at any
 * opacity but a literal 0 or below, or with none, reads as black at that opacity.
 */
function drawTransparentAsBlack(graphs: readonly JsonObject[]): string | null {
  const changed = new Set<string>()
  for (const { action, graph } of actionsOf(graphs)) {
    const color = isObject(action.color) ? action.color : null
    const name = color?.name
    if (!isObject(name) || name.source !== 'literal' || name.value !== 'transparent') continue
    if (isLiteralAtOrBelow(color?.opacity, 0)) continue
    name.value = 'black'
    changed.add(graph)
  }
  return changed.size > 0
    ? `Transparent above opacity 0 in ${[...changed].join(', ')} now reads black at that opacity, as it did in older versions.`
    : null
}

/**
 * Format version 1 waited a Wait For delay once whatever its count, so a literal count other than 1
 * on one, 0 and fractions included, reads as 1.
 */
function countDelayWaitsOnce(graphs: readonly JsonObject[]): string | null {
  const changed = new Set<string>()
  for (const { action, graph } of actionsOf(graphs)) {
    const timing = isObject(action.timing) ? action.timing : null
    const condition = timing?.waitForCondition
    if (!isObject(condition) || condition.source !== 'literal' || condition.value !== 'delay')
      continue
    const count = timing?.waitForConditionCount
    if (!isObject(count) || count.source !== 'literal' || typeof count.value !== 'number') continue
    if (count.value === 1) continue
    count.value = 1
    changed.add(graph)
  }
  return changed.size > 0
    ? `A Wait For delay counted other than once in ${[...changed].join(', ')} now waits once, as it did in older versions.`
    : null
}

const notesOf = (notes: ReadonlyArray<string | null>): string[] =>
  notes.filter((note): note is string => note !== null)

/**
 * Version 1 to 2. A version 1 file an older release wrote, as {@link isOlderReleaseFile} picks it
 * out, reads transparent as black and counts a Wait For delay once. Any other version 1 file is a
 * library a later build shipped on the version 2 rules, and takes the version alone.
 */
const fromVersion1: FormatStep = {
  from: 1,
  apply(file, { kind }) {
    if (!isOlderReleaseFile(kind, file)) return []
    const graphs = graphsOf(file)
    return notesOf([
      drawTransparentAsBlack(graphs),
      holdTransparentAsBlack(file, graphs),
      countDelayWaitsOnce(graphs),
    ])
  },
}

/** Every step, in order from version 1. The last reads the version below {@link NODE_FILE_VERSION}. */
export const FORMAT_STEPS: readonly FormatStep[] = [fromVersion1]

/** The oldest file format version a file can declare. */
const FIRST_VERSION = 1

/** A file's declared format version when it is a whole number, or null. */
function versionOf(file: unknown): number | null {
  if (!isObject(file)) return null
  const { version } = file
  return typeof version === 'number' && Number.isInteger(version) ? version : null
}

/**
 * Brings a parsed file of an older format version forward in place, running every step from its
 * version up and then setting its version to {@link NODE_FILE_VERSION}. A file at this build's
 * version, a newer one, or with no whole-number version from 1 up is left as it is. Returns the
 * steps' notes and whether the version changed.
 */
export function bringForward(
  file: JsonObject,
  rules: FormatStepRules,
): { notes: string[]; versionRaised: boolean } {
  const version = versionOf(file)
  if (version === null || version < FIRST_VERSION || version >= NODE_FILE_VERSION) {
    return { notes: [], versionRaised: false }
  }
  const notes = FORMAT_STEPS.filter((step) => step.from >= version).flatMap((step) =>
    step.apply(file, rules),
  )
  file.version = NODE_FILE_VERSION
  return { notes, versionRaised: true }
}

/**
 * The message a parsed file of a newer format version than this build reads is refused with, or
 * null for any other value.
 */
export function newerFormatRefusal(file: unknown): string | null {
  const version = versionOf(file)
  if (version === null || version <= NODE_FILE_VERSION) return null
  return `Written by a newer Photonics (file format ${version}, this build reads up to ${NODE_FILE_VERSION}). Update Photonics to use it.`
}
