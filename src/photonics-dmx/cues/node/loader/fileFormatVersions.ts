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

/** Variable types whose value is a colour or a list of colours. */
const COLOUR_TYPES: ReadonlySet<unknown> = new Set(['color', 'color-array'])

/** Variable scopes whose value every cue of the group shares. */
const SHARED_SCOPES: ReadonlySet<unknown> = new Set(['cue-group', 'cross-group'])

/** Whether a variable of the name given holds a colour a slot reads. */
type ReadsAsColour = (name: unknown) => boolean

const declarationsIn = (list: unknown): JsonObject[] =>
  Array.isArray(list) ? list.filter(isObject) : []

/** The name of the variable a value source reads, or null when it reads none. */
const variableRead = (source: unknown): string | null =>
  isObject(source) && source.source === 'variable' && typeof source.name === 'string'
    ? source.name
    : null

/** The writes a variable node makes: its own single write and each of its assignments. */
const variableWrites = (node: JsonObject): JsonObject[] => [
  node,
  ...(Array.isArray(node.assignments) ? node.assignments.filter(isObject) : []),
]

/** A random node's rolls: its own single roll and each of its listed rolls. */
const randomRolls = (node: JsonObject): JsonObject[] => [
  node,
  ...(Array.isArray(node.rolls) ? node.rolls.filter(isObject) : []),
]

/**
 * Which variables of a file hold a colour a slot reads. A colour slot reads text as a colour name,
 * so a variable of any type counts when one reads it: one declared as a colour or colour list, one
 * an action's colour name, a colour list or a colour assignment reads, one an effect raiser passes
 * on, and one copied into any of these. The effect a raiser passes to sits in another file, so what
 * it passes counts as read. A name a graph declares at cue scope is that graph's own, and any
 * other is the group's.
 */
function colourVariables(
  file: JsonObject,
  graphs: readonly JsonObject[],
): { group: ReadsAsColour; graph: (index: number) => ReadsAsColour } {
  const own = graphs.map(
    (graph) =>
      new Set(
        declarationsIn(graph.variables)
          .filter((d) => !SHARED_SCOPES.has(d.scope))
          .map((d) => d.name),
      ),
  )
  const keyOf = (index: number, name: string): string =>
    own[index]?.has(name) ? `${index}/${name}` : `group/${name}`
  const colour = new Set<string>()
  /** For each variable, the variables whose value is copied into it. */
  const copiedFrom = new Map<string, Set<string>>()

  const group = isObject(file.group) ? file.group.variables : undefined
  for (const declaration of declarationsIn(group)) {
    if (COLOUR_TYPES.has(declaration.type)) colour.add(`group/${String(declaration.name)}`)
  }
  graphs.forEach((graph, index) => {
    const mark = (name: unknown): void => {
      if (typeof name === 'string') colour.add(keyOf(index, name))
    }
    const copy = (into: unknown, from: unknown): void => {
      if (typeof into !== 'string' || typeof from !== 'string') return
      const key = keyOf(index, into)
      copiedFrom.set(key, (copiedFrom.get(key) ?? new Set()).add(keyOf(index, from)))
    }
    for (const declaration of declarationsIn(graph.variables)) {
      if (COLOUR_TYPES.has(declaration.type)) mark(declaration.name)
    }
    for (const { action } of actionsOf([graph])) {
      if (isObject(action.color)) mark(variableRead(action.color.name))
    }
    const nodes = isObject(graph.nodes) ? graph.nodes : {}
    for (const node of logicNodesOf(nodes)) {
      if (node.logicType === 'variable') {
        for (const write of variableWrites(node)) {
          if (COLOUR_TYPES.has(write.valueType)) mark(variableRead(write.value))
          else copy(write.varName, variableRead(write.value))
        }
      } else if (node.logicType === 'indexed-variable') {
        if (COLOUR_TYPES.has(node.valueType)) {
          mark(node.varName)
          mark(variableRead(node.value))
        } else if (node.mode === 'set') {
          copy(node.varName, variableRead(node.value))
        }
        if (node.mode !== 'set') copy(node.assignTo, node.varName)
      } else if (node.logicType === 'color-from-index') {
        mark(variableRead(node.colors))
      }
    }
    for (const raiser of Array.isArray(nodes.effectRaisers) ? nodes.effectRaisers : []) {
      if (!isObject(raiser) || !isObject(raiser.parameterValues)) continue
      for (const source of Object.values(raiser.parameterValues)) mark(variableRead(source))
    }
  })

  const pending = [...colour]
  for (let key = pending.pop(); key !== undefined; key = pending.pop()) {
    for (const source of copiedFrom.get(key) ?? []) {
      if (colour.has(source)) continue
      colour.add(source)
      pending.push(source)
    }
  }

  return {
    group: (name) => colour.has(`group/${String(name)}`),
    graph: (index) => (name) => typeof name === 'string' && colour.has(keyOf(index, name)),
  }
}

/**
 * Reads transparent as black in the initial value of each declaration of a colour type, or of one
 * a colour slot reads. Returns whether one held it.
 */
function blackenInitialValues(declarations: unknown, readsAsColour: ReadsAsColour): boolean {
  let changed = false
  for (const declaration of declarationsIn(declarations)) {
    if (!COLOUR_TYPES.has(declaration.type) && !readsAsColour(declaration.name)) continue
    const value = transparentAsBlack(declaration.initialValue)
    if (value === declaration.initialValue) continue
    declaration.initialValue = value
    changed = true
  }
  return changed
}

/**
 * Reads transparent as black in a random node's choice lists that a colour slot reads. Returns
 * whether one held it.
 */
function blackenChoices(node: JsonObject, readsAsColour: ReadsAsColour): boolean {
  let changed = false
  for (const roll of randomRolls(node)) {
    if (!readsAsColour(roll.assignTo)) continue
    const choices = transparentAsBlack(roll.choices)
    if (choices === roll.choices) continue
    roll.choices = choices
    changed = true
  }
  return changed
}

/**
 * The value sources a colour slot reads among those a graph's variable and indexed variable nodes
 * set, its colour lists and its raiser parameters.
 */
function colourValueSources(nodes: JsonObject, readsAsColour: ReadsAsColour): unknown[] {
  const sources: unknown[] = []
  const isColour = (write: JsonObject, name: unknown): boolean =>
    COLOUR_TYPES.has(write.valueType) || readsAsColour(name)
  for (const node of logicNodesOf(nodes)) {
    if (node.logicType === 'variable') {
      for (const write of variableWrites(node)) {
        if (isColour(write, write.varName)) sources.push(write.value)
      }
    } else if (node.logicType === 'indexed-variable') {
      if (isColour(node, node.varName)) sources.push(node.value)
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
 * Format version 1 drew transparent as black wherever its name came from, so it reads as black
 * where a colour slot reads it: in a variable's initial value, a value a variable or indexed
 * variable node sets, a colour list, a random choice and an effect raiser parameter. Text no colour
 * slot reads stays as it is.
 */
function holdTransparentAsBlack(file: JsonObject, graphs: readonly JsonObject[]): string | null {
  const changed = new Set<string>()
  const colours = colourVariables(file, graphs)
  if (isObject(file.group) && blackenInitialValues(file.group.variables, colours.group)) {
    changed.add(labelOf(file.group))
  }
  graphs.forEach((graph, index) => {
    const readsAsColour = colours.graph(index)
    const nodes = isObject(graph.nodes) ? graph.nodes : {}
    let held = blackenInitialValues(graph.variables, readsAsColour)
    for (const source of colourValueSources(nodes, readsAsColour)) {
      held = blackenLiteral(source) || held
    }
    for (const node of logicNodesOf(nodes)) {
      if (node.logicType === 'random') held = blackenChoices(node, readsAsColour) || held
    }
    if (held) changed.add(labelOf(graph))
  })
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

const notesOf = (notes: ReadonlyArray<string | null>): string[] =>
  notes.filter((note): note is string => note !== null)

/**
 * Version 1 to 2. A version 1 file an older release wrote, as {@link isOlderReleaseFile} picks it
 * out, reads transparent as black. Any other version 1 file is a library a later build shipped on
 * the version 2 rules, and takes the version alone.
 */
const fromVersion1: FormatStep = {
  from: 1,
  apply(file, { kind }) {
    if (!isOlderReleaseFile(kind, file)) return []
    const graphs = graphsOf(file)
    return notesOf([drawTransparentAsBlack(graphs), holdTransparentAsBlack(file, graphs)])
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
