import {
  ActionNode,
  AudioEventNodeUnion,
  AudioNodeCueDefinition,
  BaseEventNode,
  EffectRaiserNode,
  VariableDefinition,
  NetEventNode,
  NetNodeCueDefinition,
  NodeCueMode,
} from '../../types/nodeCueTypes'
import { AbstractGraphBuilder, CompiledGraphBase } from './AbstractGraphBuilder'
import { CompilationError } from './CompilationError'
import { detectCycles } from '../utils/graphCycles'

/**
 * Error thrown by {@link NodeCueCompiler} when a cue graph is invalid. A
 * {@link CompilationError} subclass so callers can distinguish cue-compile
 * failures from effect-compile failures via `instanceof` / `error.name`.
 */
export class NodeCueCompilationError extends CompilationError {
  constructor(message: string) {
    super(message)
    this.name = 'NodeCueCompilationError'
  }
}

export interface CompiledNodeCue<TEvent extends BaseEventNode> extends CompiledGraphBase<TEvent> {
  definition: NetNodeCueDefinition | AudioNodeCueDefinition
  effectRaiserMap: Map<string, EffectRaiserNode>
  /** Group-level variable definitions; set by loader from file.group.variables */
  groupVariables?: VariableDefinition[]
  /**
   * Which domain authored this cue, carried from the file's directory through compilation so the
   * runtime can resolve its event gate and cue-data extractor. Definitions carry no mode of their
   * own, only files do, so the compiler is told.
   */
  mode: NodeCueMode
}

/**
 * How a cue definition is addressed: a lighting cue by whichever key its family uses, a motion cue by
 * its own id. Used where a cue has to be named without knowing which family it came from.
 */
export function cueKeyOf(definition: NetNodeCueDefinition | AudioNodeCueDefinition): string {
  if (definition.kind !== 'lighting') return definition.id
  return 'cueType' in definition ? definition.cueType : definition.cueTypeId
}

export type CompiledNetCue = CompiledNodeCue<NetEventNode>
export type CompiledAudioCue = CompiledNodeCue<AudioEventNodeUnion>

export class NodeCueCompiler extends AbstractGraphBuilder {
  /**
   * Compile a cue for a known mode. `mode` is required because a definition carries no mode of its
   * own: yarg and rb3 share one definition shape and are told apart only by the directory the file
   * came from, which the loader passes through.
   */
  public static compileCue<TEvent extends BaseEventNode = NetEventNode>(
    definition: NetNodeCueDefinition | AudioNodeCueDefinition,
    mode: NodeCueMode,
  ): CompiledNodeCue<TEvent> {
    return this.buildCompiled<TEvent>(definition, mode)
  }

  private static buildCompiled<TEvent extends BaseEventNode>(
    definition: NetNodeCueDefinition | AudioNodeCueDefinition,
    mode: NodeCueMode,
  ): CompiledNodeCue<TEvent> {
    const events = definition.nodes.events as unknown as TEvent[]
    const actions = (definition.nodes.actions ?? []) as ActionNode[]
    const logic = definition.nodes.logic ?? []
    const eventRaisers = definition.nodes.eventRaisers ?? []
    const eventListeners = definition.nodes.eventListeners ?? []
    const effectRaisers = definition.nodes.effectRaisers ?? []
    const eventDefinitions = definition.events ?? []

    // Cue-specific policy: at least one event node is required.
    if (!events.length) {
      throw new NodeCueCompilationError('At least one event node is required.')
    }

    // Cue-specific policy: at least one action/raiser/listener node is required.
    if (
      !actions.length &&
      !eventRaisers.length &&
      !eventListeners.length &&
      !effectRaisers.length
    ) {
      throw new NodeCueCompilationError(
        `At least one action, event raiser, event listener, or effect raiser node is required. Cue '${definition.name}' (${cueKeyOf(definition)}) has none.`,
      )
    }

    // Cue-specific policy: a loop of logic nodes none of which can wait runs without end, so the
    // cue holding it is refused and the rest of its file loads.
    const [loop] = detectCycles(definition.connections, logic)
    if (loop) throw new NodeCueCompilationError(loop)

    // Cue-specific extra map: effect-raiser nodes (also valid connection endpoints).
    const effectRaiserMap = new Map(effectRaisers.map((raiser) => [raiser.id, raiser]))

    // Cue-specific policy: a stop-effect node stops one of this cue's own effect raisers.
    for (const node of logic) {
      if (node.logicType !== 'stop-effect' || effectRaiserMap.has(node.raiserId)) continue
      throw new NodeCueCompilationError(
        `Stop Effect node '${node.id}' names '${node.raiserId}', which is not an effect raiser in this cue.`,
      )
    }

    const core = this.buildCompiledCore<TEvent>(
      { events, actions, logic, eventRaisers, eventListeners },
      definition.connections,
      eventDefinitions,
      {
        createError: (message) => new NodeCueCompilationError(message),
        extraEndpointMaps: [effectRaiserMap],
        // Reachability starts from every event then every event listener
        // (listeners are triggered by runtime events).
        reachabilityEntryIds: [
          ...events.map((event) => event.id),
          ...eventListeners.map((listener) => listener.id),
        ],
        unreachableSuffix: 'any event',
      },
    )

    return {
      definition,
      mode,
      eventMap: core.eventMap,
      actionMap: core.actionMap,
      logicMap: core.logicMap,
      eventRaiserMap: core.eventRaiserMap,
      eventListenerMap: core.eventListenerMap,
      effectRaiserMap,
      eventDefinitions,
      adjacency: core.adjacency,
    }
  }
}
