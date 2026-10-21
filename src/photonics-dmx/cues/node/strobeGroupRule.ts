import { isStrobeCueType } from '../types/cueTypeCatalog'
import type {
  ActionNode,
  AudioNodeCueDefinition,
  EffectRaiserNode,
  LogicNode,
  NetNodeCueDefinition,
  ValueSource,
} from '../types/nodeCueTypes'
import { groupNames } from './cueValueRules'

/**
 * A lighting cue draws on the strobe group only when it is a strobe cue: a YARG or RB3 Strobe_*
 * cue, or an audio strobe-style cue. Every other lighting cue finds the group empty, so Strobes
 * Disabled stops whatever flashes it. A motion cue moves the strobe group like any other.
 */
export function drawsOnStrobeGroup(cue: NetNodeCueDefinition | AudioNodeCueDefinition): boolean {
  if (cue.kind !== 'lighting') return true
  if ('cueTypeId' in cue) return cue.style === 'strobe'
  return isStrobeCueType(cue.cueType)
}

/** The nodes of a graph that can name the strobe group. */
export interface StrobeGroupGraph {
  actions?: readonly ActionNode[]
  logic?: readonly LogicNode[]
  effectRaisers?: readonly EffectRaiserNode[]
}

const namesStrobe = (source: ValueSource | undefined): boolean =>
  source?.source === 'literal' && groupNames(source.value).includes('strobe')

/**
 * Each node that names the strobe group: a config-data node reading `strobe-lights-array`, an
 * action targeting the group by name, or an effect raiser handing the effect its name.
 */
export function strobeGroupReaders(graph: StrobeGroupGraph): { id: string; label: string }[] {
  const actions = (graph.actions ?? [])
    .filter((action) => namesStrobe(action.target?.groups))
    .map((action) => ({ id: action.id, label: `action '${action.label ?? action.id}'` }))
  const logic = (graph.logic ?? [])
    .filter(
      (node): node is Extract<LogicNode, { logicType: 'config-data' }> =>
        node.logicType === 'config-data' && node.dataProperty === 'strobe-lights-array',
    )
    .map((node) => ({ id: node.id, label: `config-data '${node.label ?? node.id}'` }))
  const raisers = (graph.effectRaisers ?? [])
    .filter((raiser) => Object.values(raiser.parameterValues ?? {}).some(namesStrobe))
    .map((raiser) => ({ id: raiser.id, label: `effect raiser '${raiser.label ?? raiser.id}'` }))
  return [...actions, ...logic, ...raisers]
}

/** The warning for a reader of the strobe group in a cue that is not a strobe cue. */
export function strobeGroupWarning(cueName: string, readerLabel: string): string {
  return `cue '${cueName}': ${readerLabel} names the strobe group, which only a strobe cue lights, so it lights nothing there.`
}
