/**
 * Brings a parsed cue or effect file an older build wrote onto what this build accepts, before
 * validation: a cue with no kind reads as lighting, a retired blend mode as replace, an unknown
 * easing as the default, an unused wait count is dropped, `half-beat` reads as `beat`, a variable
 * name the editor once accepted is renamed with every use of it, an initial value other than a
 * colour takes its type, and an action layer above the top cue layer reads as that layer. In a
 * file an older release wrote, transparent reads as black where an action draws it above opacity 0
 * and where a variable, an indexed variable slot, a colour list, a random choice or an effect
 * parameter holds it, and a Wait For delay with any literal count counts once. A file an older
 * release wrote takes this build's format version once brought forward.
 * Values this build does not know are noted apart from what an older build wrote.
 */
import {
  NODE_FILE_VERSION,
  VARIABLE_NAME_PATTERN,
  VARIABLE_TYPES,
  isVariableName,
} from '../../types/nodeCueTypes'
import type { VariableType } from '../../types/nodeCueTypes'
import { MAX_NODE_LAYER } from '../../../constants/nodeConstants'
import { renameExpressionVariables } from '../runtime/expressionEvaluator'
import { readHalfBeatAsBeat } from '../schema/migrations'
import { isOlderReleaseFile } from './olderReleaseFiles'
import type { NodeFileKind } from './shippedNodeFiles'
import {
  DEFAULT_EASING,
  initialValueAsRead,
  initialValueIssue,
  literalIssue,
} from '../cueValueRules'

type JsonObject = Record<string, unknown>

const isObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Blend modes the editor offered up to v0.5.5. Both blend as replace. */
const RETIRED_BLEND_MODES: ReadonlySet<unknown> = new Set(['multiply', 'overlay'])

/** Easing names outside every build's easing set that libraries older builds shipped stored. */
const OLDER_EASINGS: ReadonlySet<unknown> = new Set(['sin-out'])

/** What a load changed in a parsed file, one note per kind of change. */
export interface NodeFileChanges {
  /** Changes to what an older build wrote. */
  older: string[]
  /**
   * Values this build does not know, each read as what it plays as here or left for the compiler
   * to report. A newer build may have written them, so the file is left as it is on disk.
   */
  unknown: string[]
}

/** Logic node fields that hold one variable name. */
export const NAME_FIELDS = [
  'varName',
  'assignTo',
  'anchorVar',
  'assignPhase',
  'assignBeatMs',
  'assignBarMs',
  'assignPhraseMs',
  'assignCycles',
  'assignOpenMs',
  'assignGroupSize',
  'assignIndex',
  'assignColor',
  'assignEdge',
  'sourceVariable',
  'currentLightVariable',
  'currentIndexVariable',
] as const

/** Logic node fields that hold a list of variable names. */
const NAME_LIST_FIELDS = ['sourceVariables', 'variablesToLog'] as const

/** A cue file's cues, or an effect file's effects. */
function graphsOf(file: JsonObject): JsonObject[] {
  const list = Array.isArray(file.cues)
    ? file.cues
    : Array.isArray(file.effects)
      ? file.effects
      : []
  return list.filter(isObject)
}

export const labelOf = (graph: JsonObject): string =>
  `'${typeof graph.name === 'string' ? graph.name : String(graph.id)}'`

/** The actions of every graph, each with the label of the graph it sits in. */
function actionsOf(graphs: readonly JsonObject[]): { action: JsonObject; graph: string }[] {
  return graphs.flatMap((graph) => {
    const actions = isObject(graph.nodes) ? graph.nodes.actions : undefined
    return Array.isArray(actions)
      ? actions.filter(isObject).map((action) => ({ action, graph: labelOf(graph) }))
      : []
  })
}

/** What decides how a file is brought forward. */
export interface OlderFileRules {
  /** The kind of file, a cue file or an effect file. */
  kind: NodeFileKind
  /** The renames of the effect files a cue raises from. */
  effectFileRenames?: EffectFileRenames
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

/** Builds before v0.5.3 stored a cue with no kind, and every cue they had was a lighting cue. */
function defaultCueKinds(file: JsonObject): string | null {
  const cues = Array.isArray(file.cues) ? file.cues.filter(isObject) : []
  const changed = cues.filter((cue) => !('kind' in cue))
  for (const cue of changed) cue.kind = 'lighting'
  return changed.length > 0 ? 'Cues stored with no kind now read as lighting cues.' : null
}

function retireBlendModes(graphs: readonly JsonObject[]): string | null {
  const changed = new Set<string>()
  for (const { action, graph } of actionsOf(graphs)) {
    const blendMode = isObject(action.color) ? action.color.blendMode : null
    if (
      isObject(blendMode) &&
      blendMode.source === 'literal' &&
      RETIRED_BLEND_MODES.has(blendMode.value)
    ) {
      blendMode.value = 'replace'
      changed.add(graph)
    }
  }
  return changed.size > 0
    ? `Retired blend mode multiply or overlay in ${[...changed].join(', ')} now reads replace.`
    : null
}

/**
 * An easing literal the runtime does not know plays as the default easing, so it reads as that.
 * Those `fromOlderBuild` picks out are the names older builds shipped, and the rest are names this
 * build does not know. The oldest files hold the easing as a bare string, which validation later
 * wraps.
 */
function replaceUnknownEasings(
  graphs: readonly JsonObject[],
  fromOlderBuild: boolean,
): string | null {
  const values = new Set<string>()
  const changed = new Set<string>()
  const replaces = (value: unknown): boolean =>
    literalIssue('easing', value) !== null && OLDER_EASINGS.has(value) === fromOlderBuild
  for (const { action, graph } of actionsOf(graphs)) {
    const timing = isObject(action.timing) ? action.timing : null
    if (!timing) continue
    const easing = timing.easing
    if (isObject(easing) && easing.source === 'literal') {
      if (!replaces(easing.value)) continue
      values.add(`'${String(easing.value)}'`)
      easing.value = DEFAULT_EASING
    } else if (typeof easing === 'string') {
      if (!replaces(easing)) continue
      values.add(`'${easing}'`)
      timing.easing = DEFAULT_EASING
    } else {
      continue
    }
    changed.add(graph)
  }
  if (changed.size === 0) return null
  const where = `${[...values].join(', ')} in ${[...changed].join(', ')}`
  return fromOlderBuild
    ? `Unknown easing ${where} now reads ${DEFAULT_EASING}.`
    : `Easing ${where} is not one this version knows and plays as ${DEFAULT_EASING}.`
}

/** Each wait condition field, with the field that counts how many times it must fire. */
const COUNTED_WAITS = [
  ['waitForCondition', 'waitForConditionCount'],
  ['waitUntilCondition', 'waitUntilConditionCount'],
] as const

/**
 * A wait with no condition never counts, so a count below one on it is dropped. The Stage Kit
 * library the v0.4 builds shipped stored a count of 0 there.
 */
function dropUncountedWaitCounts(graphs: readonly JsonObject[]): string | null {
  const changed = new Set<string>()
  for (const { action, graph } of actionsOf(graphs)) {
    const timing = isObject(action.timing) ? action.timing : null
    if (!timing) continue
    for (const [conditionField, countField] of COUNTED_WAITS) {
      const condition = timing[conditionField]
      const count = timing[countField]
      if (!isObject(condition) || condition.source !== 'literal' || condition.value !== 'none') {
        continue
      }
      if (!isObject(count) || count.source !== 'literal' || Number(count.value) >= 1) continue
      delete timing[countField]
      changed.add(graph)
    }
  }
  return changed.size > 0
    ? `A wait count below one on a wait with no condition in ${[...changed].join(', ')} is dropped.`
    : null
}

/** The `half-beat` an older editor offered, which plays here as `beat`. */
function readHalfBeatsAsBeats(graphs: readonly JsonObject[]): string | null {
  const changed = graphs.filter((graph) => readHalfBeatAsBeat(graph.nodes)).map(labelOf)
  return changed.length > 0
    ? `'half-beat' in ${changed.join(', ')} now reads beat, which also fires on the first beat of each bar and ends a wait on the next beat.`
    : null
}

/**
 * A name that passes {@link isVariableName}: each other character becomes an underscore, a leading
 * digit gets an underscore before it, and a numbered suffix keeps it clear of names in `taken` and
 * of the built-in expression names.
 */
function conformingVariableName(name: string, taken: ReadonlySet<string>): string {
  const cleaned = name.replace(/[^a-zA-Z0-9_]/g, '_')
  const base = /^[a-zA-Z_]/.test(cleaned) ? cleaned : `_${cleaned}`
  let candidate = base
  for (let n = 2; taken.has(candidate) || !isVariableName(candidate); n++) {
    candidate = `${base}_${n}`
  }
  return candidate
}

/** Every variable declaration in the file: a cue file's group variables and each graph's own. */
function declarationsOf(file: JsonObject, graphs: readonly JsonObject[]): JsonObject[] {
  const lists = [isObject(file.group) ? file.group.variables : undefined]
  for (const graph of graphs) lists.push(graph.variables)
  return lists.flatMap((list) => (Array.isArray(list) ? list.filter(isObject) : []))
}

const isVariableType = (value: unknown): value is VariableType =>
  (VARIABLE_TYPES as readonly unknown[]).includes(value)

/**
 * Colour initial values are left to validation. Every build offered only the colours this one
 * knows, so another name comes from a hand edit.
 */
const COLOR_TYPES: ReadonlySet<unknown> = new Set(['color', 'color-array'])

/**
 * An initial value its variable's type cannot hold is read by the runtime as something else, so it
 * is stored as what the runtime reads, such as an unreadable number as 0.
 */
function conformInitialValues(declarations: readonly JsonObject[]): string | null {
  const changed: string[] = []
  for (const declaration of declarations) {
    const { type, initialValue, name } = declaration
    if (!isVariableType(type) || COLOR_TYPES.has(type)) continue
    if (initialValueIssue(type, initialValue) === null) continue
    declaration.initialValue = initialValueAsRead(type, initialValue)
    changed.push(`'${String(name)}' is now ${JSON.stringify(declaration.initialValue)}`)
  }
  return changed.length > 0
    ? `Initial values their type cannot hold now hold what the cue reads: ${changed.join(', ')}.`
    : null
}

/**
 * Renames every variable use under `node`: variable value sources, logic node name fields and the
 * identifiers an expression reads as variables.
 */
function renameUses(node: unknown, renames: ReadonlyMap<string, string>): void {
  if (Array.isArray(node)) {
    for (const item of node) renameUses(item, renames)
    return
  }
  if (!isObject(node)) return
  if (node.source === 'variable' && typeof node.name === 'string') {
    node.name = renames.get(node.name) ?? node.name
  }
  if (node.logicType === 'expression' && typeof node.expression === 'string') {
    node.expression = renameExpressionVariables(node.expression, renames)
  }
  for (const field of NAME_FIELDS) {
    const value = node[field]
    if (typeof value === 'string') node[field] = renames.get(value) ?? value
  }
  for (const field of NAME_LIST_FIELDS) {
    const value = node[field]
    if (Array.isArray(value)) {
      node[field] = value.map(
        (name) => (typeof name === 'string' ? renames.get(name) : name) ?? name,
      )
    }
  }
  for (const child of Object.values(node)) renameUses(child, renames)
}

/**
 * The renames an effect file's load gives its declared variable names, by the effect file's group
 * id. A raiser passes its parameters by those names.
 */
export type EffectFileRenames = (effectFileId: string) => ReadonlyMap<string, string> | undefined

/**
 * The renames of the effect file a cue's raiser raises from, found through the cue's references.
 */
function referencedRenames(
  graph: JsonObject,
  raiser: JsonObject,
  effectFileRenames: EffectFileRenames | undefined,
): ReadonlyMap<string, string> | undefined {
  const references = Array.isArray(graph.effects) ? graph.effects.filter(isObject) : []
  const reference = references.find((ref) => ref.effectId === raiser.effectId)
  return typeof reference?.effectFileId === 'string'
    ? effectFileRenames?.(reference.effectFileId)
    : undefined
}

/**
 * An effect raiser passes its parameters by the effect's variable names. The effect file renames a
 * non-conforming one on its own load, so the raiser's key takes the name `renamesFor` says the
 * effect gave it, and follows the same rule when the effect's renames are not known.
 */
function renameRaiserParameters(
  graph: JsonObject,
  renamesFor: (raiser: JsonObject) => ReadonlyMap<string, string> | undefined,
  renamed: Array<readonly [string, string]>,
): void {
  const raisers = isObject(graph.nodes) ? graph.nodes.effectRaisers : undefined
  if (!Array.isArray(raisers)) return
  for (const raiser of raisers) {
    if (!isObject(raiser) || !isObject(raiser.parameterValues)) continue
    const keys = Object.keys(raiser.parameterValues)
    if (keys.every(isVariableName)) continue
    const effectRenames = renamesFor(raiser)
    const taken = new Set(keys.filter(isVariableName))
    const next: JsonObject = {}
    for (const [key, value] of Object.entries(raiser.parameterValues)) {
      const name = isVariableName(key)
        ? key
        : effectRenames?.get(key) ?? conformingVariableName(key, taken)
      taken.add(name)
      if (name !== key) renamed.push([key, name])
      next[name] = value
    }
    raiser.parameterValues = next
  }
}

/** The name each declared variable a file's load renames takes, by its old name. */
function declaredRenames(declarations: readonly JsonObject[]): Map<string, string> {
  const names = declarations.flatMap((d) => (typeof d.name === 'string' ? [d.name] : []))
  const taken = new Set(names)
  const renames = new Map<string, string>()
  for (const name of names) {
    if (name === '' || isVariableName(name) || renames.has(name)) continue
    const next = conformingVariableName(name, taken)
    taken.add(next)
    renames.set(name, next)
  }
  return renames
}

/**
 * The renames a parsed file's declared variable names take: those {@link migrateOlderNodeFile}
 * gives them, and those an earlier load gave a parameter, which it keeps as its former names.
 */
export function variableRenamesOf(file: unknown): Map<string, string> {
  if (!isObject(file)) return new Map()
  const declarations = declarationsOf(file, graphsOf(file))
  const renames = declaredRenames(declarations)
  for (const { name, formerNames } of declarations) {
    if (typeof name !== 'string' || !Array.isArray(formerNames)) continue
    for (const former of formerNames) {
      if (typeof former === 'string' && !renames.has(former)) renames.set(former, name)
    }
  }
  return renames
}

function renameVariables(
  file: JsonObject,
  graphs: readonly JsonObject[],
  effectFileRenames: EffectFileRenames | undefined,
): Array<string | null> {
  const declarations = declarationsOf(file, graphs)
  const renames = declaredRenames(declarations)

  if (renames.size > 0) {
    for (const declaration of declarations) {
      const renamed = typeof declaration.name === 'string' && renames.get(declaration.name)
      if (!renamed) continue
      // A parameter keeps the name it had, so a raiser added on a later load still finds it.
      if (declaration.isParameter === true) {
        const formerNames = Array.isArray(declaration.formerNames) ? declaration.formerNames : []
        declaration.formerNames = [...formerNames, declaration.name]
      }
      declaration.name = renamed
    }
    for (const graph of graphs) renameUses(graph.nodes, renames)
  }

  // A raiser in an effect file that raises one of the file's own effects takes the file's renames.
  const ownEffectIds = new Set(Array.isArray(file.effects) ? graphs.map((effect) => effect.id) : [])
  const renamed: Array<readonly [string, string]> = [...renames]
  for (const graph of graphs) {
    renameRaiserParameters(
      graph,
      (raiser) =>
        ownEffectIds.has(raiser.effectId)
          ? renames
          : referencedRenames(graph, raiser, effectFileRenames),
      renamed,
    )
  }
  return [
    renameNote(
      'Variable names must use letters, digits and underscores',
      renamed.filter(([from]) => !VARIABLE_NAME_PATTERN.test(from)),
    ),
    renameNote(
      'Variable names cannot be built-in expression names',
      renamed.filter(([from]) => VARIABLE_NAME_PATTERN.test(from)),
    ),
  ]
}

/** Lowers a literal layer above the top cue layer to that layer, returning the value it held. */
export function lowerToTopCueLayer(source: unknown): number | null {
  if (!isObject(source) || source.source !== 'literal') return null
  if (typeof source.value !== 'number' || !(source.value > MAX_NODE_LAYER)) return null
  const held = source.value
  source.value = MAX_NODE_LAYER
  return held
}

/** The note for `layers` lowered to the top cue layer, with where they were and how they read. */
export function topCueLayerNote(layers: ReadonlySet<number>, where: string, reads: string): string {
  const values = [...layers].sort((a, b) => a - b).join(', ')
  return `Layer ${values} ${where} ${reads} ${MAX_NODE_LAYER}, the top layer a cue draws on.`
}

/**
 * Builds up to v0.7.0 shipped their strobes on layer 255, which is the blackout's alone. A literal
 * action layer above the top layer a cue draws on reads as that layer.
 */
function drawActionsOnTopCueLayer(graphs: readonly JsonObject[]): string | null {
  const values = new Set<number>()
  const changed = new Set<string>()
  for (const { action, graph } of actionsOf(graphs)) {
    const held = lowerToTopCueLayer(action.layer)
    if (held === null) continue
    values.add(held)
    changed.add(graph)
  }
  if (changed.size === 0) return null
  return topCueLayerNote(values, `in ${[...changed].join(', ')}`, 'now reads')
}

/**
 * A note naming each rename once. A raiser key follows the effect it raises, so it can take
 * another name than a variable of the same name.
 */
function renameNote(
  rule: string,
  renamed: ReadonlyArray<readonly [string, string]>,
): string | null {
  if (renamed.length === 0) return null
  const pairs = new Set(renamed.map(([from, to]) => `'${from}' is now '${to}'`))
  return `${rule}: ${[...pairs].join(', ')}.`
}

const notesOf = (notes: ReadonlyArray<string | null>): string[] =>
  notes.filter((note): note is string => note !== null)

/**
 * Rewrites a parsed cue or effect file in place onto what this build reads: what an older build
 * wrote, and values this build does not know. Returns the notes for each, and none for a file
 * already on the current rules.
 */
export function migrateOlderNodeFile(file: unknown, rules: OlderFileRules): NodeFileChanges {
  if (!isObject(file)) return { older: [], unknown: [] }
  const { kind, effectFileRenames } = rules
  const graphs = graphsOf(file)
  const unknown = notesOf([replaceUnknownEasings(graphs, false)])
  const olderFile = isOlderReleaseFile(kind, file)
  const older = notesOf([
    defaultCueKinds(file),
    retireBlendModes(graphs),
    replaceUnknownEasings(graphs, true),
    dropUncountedWaitCounts(graphs),
    readHalfBeatsAsBeats(graphs),
    ...renameVariables(file, graphs, effectFileRenames),
    conformInitialValues(declarationsOf(file, graphs)),
    drawActionsOnTopCueLayer(graphs),
    olderFile ? drawTransparentAsBlack(graphs) : null,
    olderFile ? holdTransparentAsBlack(file, graphs) : null,
    olderFile ? countDelayWaitsOnce(graphs) : null,
  ])
  if (older.length > 0 && olderFile) file.version = NODE_FILE_VERSION
  return { older, unknown }
}
