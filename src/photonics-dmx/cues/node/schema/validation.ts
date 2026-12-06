import type { DefinedError, ValidateFunction } from 'ajv'
import { validateAudioSchema, validateRb3Schema, validateYargSchema } from './cueFiles'
import {
  validateAudioEffectDefinition,
  validateAudioEffectSchema,
  validateYargEffectDefinition,
  validateYargEffectSchema,
} from './effectFiles'
import {
  checkConditionalValidValues,
  duplicateCueIds,
  duplicateEffectReferences,
  duplicateNodeIds,
  duplicateVariableNames,
  extractStructuredErrors,
  formatErrors,
} from './helpers'
import {
  migrateEasingInEffectFile,
  migrateEasingInNodeCueFile,
  prepareAudioNodeCueFileForValidation,
} from './migrations'
import type {
  ActionNode,
  AudioNodeCueFile,
  AudioEffectFile,
  EffectDefinition,
  EffectFile,
  LogicNode,
  NodeCueFile,
  NodeCueMode,
  NetNodeCueFile,
  VariableDefinition,
  YargEffectFile,
} from '../../types/nodeCueTypes'
import type { EffectMode } from '../../types/nodeCueTypes'
import type { StructuredValidationError } from './helpers'
import { getCueDomain } from '../../domains'
import { detectCycles } from '../utils/graphCycles'
import { checkContinuousCueCalledWaits } from './audioEventPolicyCheck'
import { checkHandlerOwnedCueTypes } from './handlerOwnedCueCheck'
import { checkStrobeGroupOutsideStrobeCues } from './strobeGroupCheck'
import { checkStrobeCuesSavedPrimary } from './strobeCueStyleCheck'
import { checkLightArrayAndGroupTexts } from './lightArrayTextCheck'
import { checkEventForks, eventForkWarnings } from './eventForkCheck'
import {
  actionLiteralIssues,
  compareOperandIssue,
  initialValueIssue,
  logicLiteralIssues,
  ownedLayerUse,
  strayStopEffectWarnings,
} from '../cueValueRules'
import type { ReservedLayerUse } from '../../../controllers/sequencer/reservedLayers'

export type { StructuredValidationError } from './helpers'

export interface NodeCueValidationSuccess<T extends NodeCueFile> {
  valid: true
  data: T
  errors: []
  /**
   * Non-fatal findings: the file loads and runs, but something in it will not do what it looks like
   * it does. Kept apart from `errors` so a warning never stops an existing file from loading.
   */
  warnings: string[]
  mode: NodeCueMode
}

export interface NodeCueValidationFailure {
  valid: false
  errors: string[]
  structuredErrors?: StructuredValidationError[]
}

export type NodeCueValidationResult<T extends NodeCueFile = NodeCueFile> =
  | NodeCueValidationSuccess<T>
  | NodeCueValidationFailure

/**
 * The per-mode parts of cue-file validation. Everything else (group and cue variable names, cycle
 * detection, conditional valid-values, duplicate keys) is identical across modes and lives in
 * {@link validateCueFileForMode}.
 */
interface CueFileValidationSpec<T extends NodeCueFile> {
  mode: NodeCueMode
  /** Migrations and defaulting applied before the envelope is checked. */
  prepare: (value: unknown) => unknown
  /** Resolved per call so the mode's validator compiles on first use, not at import. */
  validate: () => ValidateFunction
  /** How a lighting cue of this mode is keyed, and how a clash reads. */
  lightingKey: (cue: T['cues'][number]) => string
  duplicateLightingMessage: (key: string, groupName: string) => string
}

/**
 * A check over a whole cue file, run after the envelope passes.
 *
 * Anything pushed to `errors` fails the file; anything pushed to `warnings` is reported while the
 * file still loads. Registered rather than called directly so a build shipping its own cue kind can
 * add its rules without editing this module.
 */
type CueSemanticCheck = (file: NodeCueFile, errors: string[], warnings: string[]) => void
const semanticChecks: CueSemanticCheck[] = []

export function registerCueSemanticCheck(check: CueSemanticCheck): void {
  semanticChecks.push(check)
}

/** Drops every registered check. Tests only, so each case starts from the built-in set. */
export function __resetCueSemanticChecksForTests(): void {
  semanticChecks.length = 0
  registerCueSemanticCheck(checkEventVocabulary)
  registerCueSemanticCheck(checkContinuousCueCalledWaits)
  registerCueSemanticCheck(checkActionLiteralWarnings)
  registerCueSemanticCheck(checkArrayCompares)
  registerCueSemanticCheck(checkInitialValues)
  registerCueSemanticCheck(checkLogicLiteralWarnings)
  registerCueSemanticCheck(checkStopEffectRaisers)
  registerCueSemanticCheck(checkLightArrayAndGroupTexts)
  registerCueSemanticCheck(checkHandlerOwnedCueTypes)
  registerCueSemanticCheck(checkStrobeGroupOutsideStrobeCues)
  registerCueSemanticCheck(checkStrobeCuesSavedPrimary)
  registerCueSemanticCheck(checkEventForks)
}

/**
 * Warn about event nodes naming an event the file's mode can never receive.
 *
 * The envelope accepts the whole net superset on purpose, so an existing file keeps loading whatever
 * it carries. That leaves one silent failure: an RB3 cue authored with `beat`, or a YARG cue with
 * `led-3`, validates and saves and then simply never fires. The editor's own dropdown cannot produce
 * one, but the JSON view and hand-edited files can.
 */
function checkEventVocabulary(file: NodeCueFile, _errors: string[], warnings: string[]): void {
  const allowed = new Set(getCueDomain(file.mode).eventTypes)
  for (const cue of file.cues) {
    for (const event of cue.nodes.events ?? []) {
      const eventType = (event as { eventType?: string }).eventType
      if (eventType && !allowed.has(eventType)) {
        warnings.push(
          `cue '${cue.name}': event '${eventType}' is never raised in ${file.mode} mode, so this node will not fire.`,
        )
      }
    }
  }
}

/** One cue or effect graph, as the warning checks read it. */
interface WarnedGraph {
  /** How a warning names the graph, e.g. `cue 'Strobe'`. */
  label: string
  mode: NodeCueMode
  actions: readonly ActionNode[]
  logic: readonly LogicNode[]
  variables: readonly VariableDefinition[]
  /** The band of kept layers the graph draws on by design, a cue's from its type. */
  ownedLayer?: ReservedLayerUse
}

/**
 * Warn about action literals the cue value rules pass with a warning, such as a wait condition that
 * never fires in the graph's mode. A literal the rules refuse fails its graph at compile.
 */
function actionLiteralWarnings(graph: WarnedGraph, warnings: string[]): void {
  for (const action of graph.actions) {
    for (const { field, issue } of actionLiteralIssues(action, graph.mode, graph.ownedLayer)) {
      if (issue.severity !== 'warning') continue
      warnings.push(
        `${graph.label}: action '${action.label ?? action.id}' ${field} ${issue.message}.`,
      )
    }
  }
}

/** Warn about a conditional that compares an array variable, which reads as 0. */
function arrayCompareWarnings(graph: WarnedGraph, warnings: string[]): void {
  for (const node of graph.logic) {
    if (node.logicType !== 'conditional') continue
    for (const side of [node.left, node.right]) {
      const issue = compareOperandIssue(side, graph.variables)
      if (issue) warnings.push(`${graph.label}: conditional '${node.id}': ${issue.message}.`)
    }
  }
}

const cueGraphs = (file: NodeCueFile): WarnedGraph[] =>
  file.cues.map((cue) => ({
    label: `cue '${cue.name}'`,
    mode: file.mode,
    actions: cue.nodes.actions ?? [],
    logic: cue.nodes.logic ?? [],
    variables: [...(file.group.variables ?? []), ...(cue.variables ?? [])],
    ownedLayer: ownedLayerUse(cue),
  }))

function checkActionLiteralWarnings(
  file: NodeCueFile,
  _errors: string[],
  warnings: string[],
): void {
  for (const graph of cueGraphs(file)) actionLiteralWarnings(graph, warnings)
}

function checkArrayCompares(file: NodeCueFile, _errors: string[], warnings: string[]): void {
  for (const graph of cueGraphs(file)) arrayCompareWarnings(graph, warnings)
}

/**
 * Warn about initial values the rules pass with a warning, such as a colour name this build does
 * not know. `label` names the group, cue or effect declaring them.
 */
function initialValueWarnings(label: string, variables: readonly VariableDefinition[]): string[] {
  return variables.flatMap(({ name, type, initialValue }) => {
    const issue = initialValueIssue(type, initialValue)
    return issue?.severity === 'warning'
      ? [`${label}: variable '${name}' initial value ${issue.message}.`]
      : []
  })
}

function checkInitialValues(file: NodeCueFile, _errors: string[], warnings: string[]): void {
  warnings.push(...initialValueWarnings(`group '${file.group.name}'`, file.group.variables ?? []))
  for (const cue of file.cues) {
    warnings.push(...initialValueWarnings(`cue '${cue.name}'`, cue.variables ?? []))
  }
}

/**
 * Warn about logic node literals the rules pass with a warning, such as a colour this build does
 * not know. The graph's declared variables tell which operands are colours.
 */
function logicLiteralWarnings(graph: WarnedGraph, warnings: string[]): void {
  for (const node of graph.logic) {
    for (const { field, issue } of logicLiteralIssues(node, graph.variables)) {
      if (issue.severity !== 'warning') continue
      warnings.push(`${graph.label}: ${node.logicType} '${node.id}' ${field} ${issue.message}.`)
    }
  }
}

function checkLogicLiteralWarnings(file: NodeCueFile, _errors: string[], warnings: string[]): void {
  for (const graph of cueGraphs(file)) logicLiteralWarnings(graph, warnings)
}

function checkStopEffectRaisers(file: NodeCueFile, _errors: string[], warnings: string[]): void {
  for (const cue of file.cues) {
    warnings.push(...strayStopEffectWarnings(cue.name, cue.nodes).map(({ message }) => message))
  }
}

registerCueSemanticCheck(checkEventVocabulary)
registerCueSemanticCheck(checkContinuousCueCalledWaits)
registerCueSemanticCheck(checkActionLiteralWarnings)
registerCueSemanticCheck(checkArrayCompares)
registerCueSemanticCheck(checkInitialValues)
registerCueSemanticCheck(checkLogicLiteralWarnings)
registerCueSemanticCheck(checkStopEffectRaisers)
registerCueSemanticCheck(checkLightArrayAndGroupTexts)
registerCueSemanticCheck(checkHandlerOwnedCueTypes)
registerCueSemanticCheck(checkStrobeGroupOutsideStrobeCues)
registerCueSemanticCheck(checkStrobeCuesSavedPrimary)
registerCueSemanticCheck(checkEventForks)

function runCueFileValidation<T extends NodeCueFile>(
  spec: CueFileValidationSpec<T>,
  value: unknown,
): NodeCueValidationResult<T> {
  const migrated = spec.prepare(value)
  const validate = spec.validate()
  if (!validate(migrated)) {
    return {
      valid: false,
      errors: formatErrors(validate.errors as DefinedError[]),
      structuredErrors: extractStructuredErrors(validate.errors as DefinedError[]),
    }
  }

  const fileData = migrated as T
  // A family's modes share one schema, so a file of the family's other mode passes it.
  if (fileData.mode !== spec.mode) {
    const message = `must be '${spec.mode}'`
    return {
      valid: false,
      errors: [`/mode: ${message}`],
      structuredErrors: [{ instancePath: '/mode', message }],
    }
  }

  const semanticErrors: string[] = []

  const groupVariables = fileData.group.variables ?? []
  for (const name of duplicateVariableNames(groupVariables)) {
    semanticErrors.push(`Duplicate group-level variable name: '${name}'`)
  }

  const seenLightingKeys = new Set<string>()
  for (const cue of fileData.cues) {
    if (cue.kind !== 'lighting') continue
    const key = spec.lightingKey(cue as T['cues'][number])
    if (seenLightingKeys.has(key)) {
      semanticErrors.push(spec.duplicateLightingMessage(key, fileData.group.name))
    }
    seenLightingKeys.add(key)
  }
  // A cue runs, and names its effects, as its group id and its own id, whatever its kind.
  for (const id of duplicateCueIds(fileData.cues)) {
    semanticErrors.push(`Duplicate cue id '${id}' in group '${fileData.group.name}'.`)
  }

  for (const cue of fileData.cues) {
    const cueVariables = cue.variables ?? []
    for (const name of duplicateVariableNames(cueVariables)) {
      semanticErrors.push(`cue '${cue.name}': Duplicate cue-level variable name: '${name}'`)
    }

    for (const id of duplicateNodeIds(cue.nodes)) {
      semanticErrors.push(`cue '${cue.name}': Duplicate node id: '${id}'`)
    }

    for (const id of duplicateEffectReferences(cue.effects ?? [])) {
      semanticErrors.push(`cue '${cue.name}': Duplicate effect reference: '${id}'`)
    }

    // Check conditional nodes: literal vs variable validValues
    const cueVarDefs: VariableDefinition[] = [...groupVariables, ...cueVariables]
    checkConditionalValidValues(cue.name, 'cue', cue.nodes.logic ?? [], cueVarDefs, semanticErrors)
  }

  const warnings: string[] = []
  for (const check of semanticChecks) {
    check(fileData, semanticErrors, warnings)
  }

  if (semanticErrors.length > 0) {
    return {
      valid: false,
      errors: semanticErrors,
    }
  }

  return {
    valid: true,
    data: fileData,
    errors: [],
    warnings,
    mode: spec.mode,
  }
}

/** A net lighting cue is keyed by its CueType, an audio one by its own cue-type id. */
const netLightingKey = (cue: NetNodeCueFile['cues'][number]): string =>
  cue.kind === 'lighting' ? cue.cueType : cue.id
const audioLightingKey = (cue: AudioNodeCueFile['cues'][number]): string =>
  cue.kind === 'lighting' ? cue.cueTypeId : cue.id

export const validateYargNodeCueFile = (value: unknown): NodeCueValidationResult<NetNodeCueFile> =>
  runCueFileValidation<NetNodeCueFile>(
    {
      mode: 'yarg',
      prepare: migrateEasingInNodeCueFile,
      validate: validateYargSchema,
      lightingKey: netLightingKey,
      duplicateLightingMessage: (key, group) => `Duplicate cueType '${key}' in group '${group}'.`,
    },
    value,
  )

export const validateRb3NodeCueFile = (value: unknown): NodeCueValidationResult<NetNodeCueFile> =>
  runCueFileValidation<NetNodeCueFile>(
    {
      mode: 'rb3',
      prepare: migrateEasingInNodeCueFile,
      validate: validateRb3Schema,
      lightingKey: netLightingKey,
      duplicateLightingMessage: (key, group) => `Duplicate cueType '${key}' in group '${group}'.`,
    },
    value,
  )

export const validateAudioNodeCueFile = (
  value: unknown,
): NodeCueValidationResult<AudioNodeCueFile> =>
  runCueFileValidation<AudioNodeCueFile>(
    {
      mode: 'audio',
      prepare: prepareAudioNodeCueFileForValidation,
      validate: validateAudioSchema,
      lightingKey: audioLightingKey,
      duplicateLightingMessage: (key, group) =>
        `Duplicate audio cue id '${key}' in group '${group}'.`,
    },
    value,
  )

/**
 * Validate against one mode's rules, for a caller that already knows the mode. The loader takes the
 * mode from the file's directory, which is the authority, so a file declaring a different mode is
 * rejected by that mode's envelope rather than being validated as whatever it claims to be.
 */
export const validateCueFileForMode = (
  mode: NodeCueMode,
  value: unknown,
): NodeCueValidationResult => {
  switch (mode) {
    case 'yarg':
      return validateYargNodeCueFile(value)
    case 'rb3':
      return validateRb3NodeCueFile(value)
    case 'audio':
      return validateAudioNodeCueFile(value)
  }
}

/** Validates a cue file by the mode it declares. */
const validateDeclaredMode = (value: unknown): NodeCueValidationResult => {
  if (!value || typeof value !== 'object') {
    return {
      valid: false,
      errors: ['File must be a JSON object'],
    }
  }

  const mode = (value as Partial<NodeCueFile>).mode
  if (mode === 'audio') {
    return validateAudioNodeCueFile(value)
  }

  if (mode === 'yarg') {
    return validateYargNodeCueFile(value)
  }

  if (mode === 'rb3') {
    return validateRb3NodeCueFile(value)
  }

  return {
    valid: false,
    errors: ['mode must be "yarg", "audio", or "rb3"'],
  }
}

/**
 * Validates a cue file the editor checks or saves, or an import brings in. A cue holding a logic
 * loop refuses the file here, as an effect's does, while the loader drops only that cue.
 */
export const validateNodeCueFile = (value: unknown): NodeCueValidationResult => {
  const result = validateDeclaredMode(value)
  if (!result.valid) return result
  const loops = result.data.cues.flatMap((cue) =>
    detectCycles(cue.connections, cue.nodes.logic ?? []).map(
      (loop) => `cue '${cue.name}': ${loop}`,
    ),
  )
  return loops.length > 0 ? { valid: false, errors: loops } : result
}

// ============================================================================
// Effect File Validation (schema + semantic parity with cue validation)
// ============================================================================

export interface EffectValidationResult<T = EffectFile> {
  valid: boolean
  data?: T
  errors: string[]
  /** Non-fatal findings, as a cue file's validation reports them. */
  warnings?: string[]
  mode?: EffectMode
  /** The effects a check by effect refused, which `data` leaves out. */
  refused?: RefusedEffect[]
}

/** An effect a check by effect refused: its id when it has one, its index in the file, and why. */
export interface RefusedEffect {
  id?: string
  index: number
  reason: string
}

/**
 * Runs the same graph-level semantic checks on a single effect definition that
 * the YARG/Audio cue validators run per-cue: duplicate variable names, duplicate
 * node ids, logic-only cycle detection and conditional literal-vs-variable
 * validValues checks. Reuses the shared helpers so effect files reach parity
 * with cue files (errors prefixed with the effect name).
 */
const checkEffectSemantics = (effect: EffectDefinition, semanticErrors: string[]): void => {
  // `nodes`/`connections` are schema-nullable on effect definitions, so guard.
  const logicNodes = effect.nodes?.logic ?? []
  const connections = effect.connections ?? []

  for (const name of duplicateVariableNames(effect.variables ?? [])) {
    semanticErrors.push(`effect '${effect.name}': Duplicate variable name: '${name}'`)
  }

  if (effect.nodes) {
    for (const id of duplicateNodeIds(effect.nodes)) {
      semanticErrors.push(`effect '${effect.name}': Duplicate node id: '${id}'`)
    }
  }

  // Check for circular dependencies (only logic-only cycles are invalid)
  const cycleErrors = detectCycles(connections, logicNodes)
  semanticErrors.push(...cycleErrors.map((e) => `effect '${effect.name}': ${e}`))

  // Check conditional nodes: literal vs variable validValues
  const effectVarDefs: VariableDefinition[] = effect.variables ?? []
  checkConditionalValidValues(effect.name, 'effect', logicNodes, effectVarDefs, semanticErrors)
}

/** How an effect is named in what its check reports. */
const effectLabel = (effect: Record<string, unknown>): string =>
  `effect '${typeof effect.name === 'string' ? effect.name : String(effect.id)}'`

/**
 * Checks an effect file of one tree effect by effect. A file whose envelope passes is valid, and
 * its `data` holds the effects that pass, while `refused` names each other one with why. A second
 * effect with an id already taken is refused.
 */
function validateEffectsOneByOne<T extends EffectFile>(
  mode: EffectMode,
  validateFile: ValidateFunction,
  validateEffect: ValidateFunction<T['effects'][number]>,
  value: unknown,
): EffectValidationResult<T> {
  if (!value || typeof value !== 'object') {
    return {
      valid: false,
      errors: ['Effect file must be a JSON object'],
    }
  }

  const migrated = migrateEasingInEffectFile(value)
  if (!validateFile(migrated)) {
    return {
      valid: false,
      errors: formatErrors(validateFile.errors as DefinedError[]),
      mode,
    }
  }

  // The envelope schema holds `effects` to an array of objects.
  const envelope = migrated as Omit<T, 'effects'> & { effects: Record<string, unknown>[] }
  const effects: T['effects'][number][] = []
  const refused: RefusedEffect[] = []
  for (const [index, effect] of envelope.effects.entries()) {
    if (!validateEffect(effect)) {
      const errors = formatErrors(validateEffect.errors as DefinedError[])
      const id = typeof effect.id === 'string' ? effect.id : undefined
      refused.push({ id, index, reason: `${effectLabel(effect)}: ${errors.join(', ')}` })
      continue
    }
    const semanticErrors: string[] = []
    if (effects.some((kept) => kept.id === effect.id)) {
      semanticErrors.push(`Duplicate effect id: '${effect.id}'`)
    }
    checkEffectSemantics(effect, semanticErrors)
    if (semanticErrors.length > 0) {
      refused.push({ id: effect.id, index, reason: semanticErrors.join(', ') })
      continue
    }
    effects.push(effect)
  }
  // Each effect kept passed the effect schema of this tree, and the rest passed the envelope.
  const file = { ...envelope, effects } as T

  const graphs: WarnedGraph[] = file.effects.map((effect) => ({
    label: `effect '${effect.name}'`,
    mode,
    actions: effect.nodes?.actions ?? [],
    logic: effect.nodes?.logic ?? [],
    variables: effect.variables ?? [],
  }))
  const warnings = file.effects.flatMap((effect) =>
    initialValueWarnings(`effect '${effect.name}'`, effect.variables ?? []),
  )
  for (const graph of graphs) actionLiteralWarnings(graph, warnings)
  for (const graph of graphs) logicLiteralWarnings(graph, warnings)
  for (const graph of graphs) arrayCompareWarnings(graph, warnings)
  for (const effect of file.effects) {
    warnings.push(
      ...eventForkWarnings(`effect '${effect.name}'`, effect.nodes ?? {}, effect.connections ?? []),
    )
  }

  return {
    valid: true,
    data: file,
    errors: [],
    warnings,
    mode,
    refused,
  }
}

/** Refuses the whole file for any effect a check by effect refused. */
function wholeFile<T extends EffectFile>(
  result: EffectValidationResult<T>,
): EffectValidationResult<T> {
  const refused = result.refused ?? []
  if (refused.length === 0) return result
  return { valid: false, errors: refused.map((effect) => effect.reason), mode: result.mode }
}

/**
 * Checks an effect file of one tree effect by effect, for the loader, which takes the tree from
 * the file's folder. A file declaring the other mode fails that tree's envelope.
 */
export const validateEffectFileByEffect = (
  mode: EffectMode,
  value: unknown,
): EffectValidationResult =>
  mode === 'yarg'
    ? validateEffectsOneByOne<YargEffectFile>(
        mode,
        validateYargEffectSchema,
        validateYargEffectDefinition,
        value,
      )
    : validateEffectsOneByOne<AudioEffectFile>(
        mode,
        validateAudioEffectSchema,
        validateAudioEffectDefinition,
        value,
      )

export const validateYargEffectFile = (value: unknown): EffectValidationResult<YargEffectFile> =>
  wholeFile(
    validateEffectsOneByOne<YargEffectFile>(
      'yarg',
      validateYargEffectSchema,
      validateYargEffectDefinition,
      value,
    ),
  )

export const validateAudioEffectFile = (value: unknown): EffectValidationResult<AudioEffectFile> =>
  wholeFile(
    validateEffectsOneByOne<AudioEffectFile>(
      'audio',
      validateAudioEffectSchema,
      validateAudioEffectDefinition,
      value,
    ),
  )

export const validateEffectFile = (value: unknown): EffectValidationResult => {
  if (!value || typeof value !== 'object') {
    return {
      valid: false,
      errors: ['File must be a JSON object'],
    }
  }

  const mode = (value as Partial<EffectFile>).mode
  if (mode === 'audio') {
    return validateAudioEffectFile(value)
  }

  if (mode === 'yarg') {
    return validateYargEffectFile(value)
  }

  return {
    valid: false,
    errors: ['mode must be either "yarg" or "audio"'],
  }
}
