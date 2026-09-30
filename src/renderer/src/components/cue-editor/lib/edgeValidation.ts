import type { Edge } from 'reactflow'
import type { ActionNode, LogicNode } from '../../../../../photonics-dmx/cues/types/nodeCueTypes'
import {
  actionMayWait,
  logicMayWait,
  reaches,
} from '../../../../../photonics-dmx/cues/node/utils/graphCycles'
import type { EditorNode, EditorNodeData } from './types'

export type EditorMode = 'cue' | 'effect'

type NodeKind = EditorNodeData['kind']

const CUE_VALID_SOURCE_KINDS: NodeKind[] = [
  'event',
  'action',
  'logic',
  'event-raiser',
  'event-listener',
  'effect-raiser',
]
const CUE_VALID_TARGET_KINDS: NodeKind[] = ['action', 'logic', 'event-raiser', 'effect-raiser']

const EFFECT_VALID_SOURCE_KINDS: NodeKind[] = [
  'event',
  'action',
  'logic',
  'event-raiser',
  'event-listener',
  'effect-listener',
]
const EFFECT_VALID_TARGET_KINDS: NodeKind[] = ['action', 'logic', 'event-raiser']

/**
 * Returns whether an edge from source to target is valid for the given editor mode.
 * Used when serializing flow to document and when validating connections interactively.
 */
export function isValidEditorEdge(
  sourceKind: NodeKind,
  targetKind: NodeKind,
  editorMode: EditorMode,
): boolean {
  const validTargets = editorMode === 'cue' ? CUE_VALID_TARGET_KINDS : EFFECT_VALID_TARGET_KINDS
  const validSources = editorMode === 'cue' ? CUE_VALID_SOURCE_KINDS : EFFECT_VALID_SOURCE_KINDS

  if (sourceKind === 'event-listener' || sourceKind === 'effect-listener') {
    return validTargets.includes(targetKind)
  }
  return validSources.includes(sourceKind) && validTargets.includes(targetKind)
}

/** Whether a node runs straight through to the nodes after it, with nothing that could wait. */
function runsWithoutWait(node: EditorNode): boolean {
  switch (node.data.kind) {
    case 'action':
      return !actionMayWait(node.data.payload as ActionNode)
    case 'logic':
      return !logicMayWait(node.data.payload as LogicNode)
    case 'event-raiser':
      return true
    default:
      return false
  }
}

/**
 * Whether adding an edge from source to target closes a loop in which no node can wait. An effect
 * re-enters its actions and raisers within one pass, so it refuses such a loop at save.
 */
export function closesLoopWithoutWait(
  sourceId: string,
  targetId: string,
  nodes: readonly EditorNode[],
  edges: readonly Pick<Edge, 'source' | 'target'>[],
): boolean {
  const withoutWait = new Set(nodes.filter(runsWithoutWait).map((node) => node.id))
  if (!withoutWait.has(sourceId) || !withoutWait.has(targetId)) return false
  const connections = edges.map((edge) => ({ from: edge.source, to: edge.target }))
  return reaches(connections, withoutWait, targetId, sourceId)
}
