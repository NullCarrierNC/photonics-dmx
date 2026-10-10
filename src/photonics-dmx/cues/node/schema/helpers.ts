import Ajv, { DefinedError, JSONSchemaType } from 'ajv'
import addFormats from 'ajv-formats'
import {
  ActionNode,
  AudioEventType,
  BaseEventNode,
  Connection,
  LogicNode,
  NodeGraph,
  ValueSource,
  VariableDefinition,
} from '../../types/nodeCueTypes'
import { NetEventType, NET_EVENT_TYPES as NET_EVENT_TYPES_SOURCE } from '../../../types'
import { AUDIO_EVENT_OPTIONS_WITH_NONE_DELAY } from '../../../constants/options'
import { findLoops, logicMayWait } from '../utils/graphCycles'

// All event types for YARG event nodes (includes system events + song events)
export const NET_EVENT_TYPES: NetEventType[] = [...NET_EVENT_TYPES_SOURCE]

export const AUDIO_EVENT_TYPES: AudioEventType[] = AUDIO_EVENT_OPTIONS_WITH_NONE_DELAY.filter(
  (t) => t !== 'audio-trigger',
)

export const LOGIC_COMPARATORS = ['>', '>=', '<', '<=', '==', '!='] as const
export const MATH_OPERATORS = ['add', 'subtract', 'multiply', 'divide', 'modulus', 'wrap'] as const

export const ajv = new Ajv({
  allErrors: true,
  allowUnionTypes: true,
  strict: false,
})
addFormats(ajv)

export const formatErrors = (errors: DefinedError[] | null | undefined): string[] => {
  if (!errors || errors.length === 0) {
    return ['Unknown validation error']
  }

  return errors.map((err) => {
    const instancePath = err.instancePath || 'file'
    const message = err.message || 'Invalid value'
    if (err.params && typeof err.params === 'object' && 'allowedValues' in err.params) {
      const p = err.params as { allowedValues: unknown }
      if (Array.isArray(p.allowedValues) && p.allowedValues.length > 0) {
        return `${instancePath}: ${message} (${(p.allowedValues as string[]).join(', ')})`
      }
    }
    return `${instancePath}: ${message}`
  })
}

export interface StructuredValidationError {
  instancePath: string
  message: string
}

export const extractStructuredErrors = (
  errors: DefinedError[] | null | undefined,
): StructuredValidationError[] => {
  if (!errors?.length) return []
  return errors.map((err) => ({
    instancePath: err.instancePath || '',
    message: err.message || 'Invalid value',
  }))
}

/**
 * Reports each loop made of logic nodes alone in which none can wait. A loop through a delay runs
 * one pass per delay, as a loop through a waiting action does.
 */
export const detectCycles = (
  connections: Connection[],
  logicNodes: readonly Pick<LogicNode, 'id' | 'logicType'>[],
): string[] => {
  const logicIds = new Set(logicNodes.filter((node) => !logicMayWait(node)).map((node) => node.id))
  return findLoops(connections, logicIds).map(
    (loop) => `Circular dependency detected: ${loop.join(' → ')}`,
  )
}

/** Each value `keys` holds more than once, in the order it first repeats. */
const repeated = (keys: Iterable<string>): string[] => {
  const seen = new Set<string>()
  const duplicates = new Set<string>()
  for (const key of keys) {
    if (seen.has(key)) duplicates.add(key)
    seen.add(key)
  }
  return [...duplicates]
}

/** Each name a list of variable definitions declares more than once. */
export const duplicateVariableNames = (variables: readonly VariableDefinition[]): string[] =>
  repeated(variables.map((variable) => variable.name))

/** Each id more than one cue in a file holds, whatever their kinds. */
export const duplicateCueIds = (cues: readonly { id: string }[]): string[] =>
  repeated(cues.map((cue) => cue.id))

/**
 * Each effect id more than one of a cue's effect references names. Raisers find their effect by
 * that id alone.
 */
export const duplicateEffectReferences = (references: readonly { effectId: string }[]): string[] =>
  repeated(references.map((reference) => reference.effectId))

/** Each node id a graph gives to more than one node, across every node category. */
export const duplicateNodeIds = (nodes: NodeGraph<BaseEventNode, ActionNode>): string[] => {
  const all = [
    ...nodes.events,
    ...nodes.actions,
    ...(nodes.logic ?? []),
    ...(nodes.eventRaisers ?? []),
    ...(nodes.eventListeners ?? []),
    ...(nodes.effectRaisers ?? []),
    ...(nodes.effectListeners ?? []),
    ...(nodes.notes ?? []),
  ]
  return repeated(all.map((node) => node.id))
}

/**
 * Semantic check: conditional nodes that compare a literal against a variable
 * with validValues must use a literal that is in the variable's validValues list.
 */
export const checkConditionalValidValues = (
  name: string,
  domain: 'cue' | 'effect',
  logicNodes: LogicNode[],
  variableDefinitions: VariableDefinition[],
  errors: string[],
): void => {
  const varMap = new Map(variableDefinitions.map((v) => [v.name, v]))
  for (const node of logicNodes) {
    if (node.logicType !== 'conditional') continue
    const left = node.left
    const right = node.right
    const literalStr = (s: ValueSource | undefined): string | null =>
      s?.source === 'literal' && s.value != null ? String(s.value) : null
    const varNameFrom = (s: ValueSource | undefined): string | null =>
      s?.source === 'variable' ? s.name : null
    const leftLiteral = literalStr(left)
    const rightVar = varNameFrom(right)
    const rightLiteral = literalStr(right)
    const leftVar = varNameFrom(left)
    if (leftLiteral !== null && rightVar !== null) {
      const def = varMap.get(rightVar)
      if (def?.validValues?.length && !def.validValues.includes(leftLiteral)) {
        errors.push(
          `${domain} '${name}': Conditional '${node.id}' compares literal "${leftLiteral}" against variable "${rightVar}" — valid values are: ${def.validValues.join(', ')}`,
        )
      }
    }
    if (rightLiteral !== null && leftVar !== null) {
      const def = varMap.get(leftVar)
      if (def?.validValues?.length && !def.validValues.includes(rightLiteral)) {
        errors.push(
          `${domain} '${name}': Conditional '${node.id}' compares literal "${rightLiteral}" against variable "${leftVar}" — valid values are: ${def.validValues.join(', ')}`,
        )
      }
    }
  }
}

// Re-export JSONSchemaType for other schema modules
export type { JSONSchemaType }
