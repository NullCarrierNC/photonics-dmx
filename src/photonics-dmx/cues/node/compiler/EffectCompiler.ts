import {
  AudioEventNodeUnion,
  AudioEffectDefinition,
  BaseEventNode,
  BaseEffectDefinition,
  EffectEventListenerNode,
  LOGIC_NODE_META,
  type LogicNodeMeta,
  NetEventNode,
  YargEffectDefinition,
  VariableDefinition,
} from '../../types/nodeCueTypes'
import { AbstractGraphBuilder, CompiledGraphBase } from './AbstractGraphBuilder'
import { CompilationError } from './CompilationError'
import { actionMayWait, findLoops, logicMayWait } from '../utils/graphCycles'

/**
 * Error thrown by {@link EffectCompiler} when an effect graph is invalid. A
 * {@link CompilationError} subclass so callers can distinguish effect-compile
 * failures from cue-compile failures via `instanceof` / `error.name`.
 */
export class EffectCompilationError extends CompilationError {
  constructor(message: string) {
    super(message)
    this.name = 'EffectCompilationError'
  }
}

export interface CompiledEffect<TEvent extends BaseEventNode> extends CompiledGraphBase<TEvent> {
  definition: BaseEffectDefinition
  effectListenerMap: Map<string, EffectEventListenerNode>
  parameters: Map<string, VariableDefinition>
}

export type CompiledYargEffect = CompiledEffect<NetEventNode>
export type CompiledAudioEffect = CompiledEffect<AudioEventNodeUnion>

export class EffectCompiler extends AbstractGraphBuilder {
  public static compileYargEffect(definition: YargEffectDefinition): CompiledYargEffect {
    return this.buildCompiled(definition)
  }

  public static compileAudioEffect(definition: AudioEffectDefinition): CompiledAudioEffect {
    return this.buildCompiled(definition)
  }

  public static compile(
    effect: YargEffectDefinition | AudioEffectDefinition,
  ): CompiledYargEffect | CompiledAudioEffect {
    if (effect.mode === 'yarg') {
      return this.compileYargEffect(effect)
    } else {
      return this.compileAudioEffect(effect)
    }
  }

  private static buildCompiled<TEvent extends BaseEventNode>(
    definition: YargEffectDefinition | AudioEffectDefinition,
  ): CompiledEffect<TEvent> {
    const events = definition.nodes.events as unknown as TEvent[]
    const actions = definition.nodes.actions
    const logic = definition.nodes.logic ?? []
    const eventRaisers = definition.nodes.eventRaisers ?? []
    const eventListeners = definition.nodes.eventListeners ?? []
    const effectListeners = definition.nodes.effectListeners ?? []
    const eventDefinitions = definition.events ?? []
    // Derive parameters from variables with isParameter: true
    const parameters = definition.variables?.filter((v) => v.isParameter) ?? []

    // Effect-specific policy: at least one effect listener (entry point) is required.
    if (effectListeners.length === 0) {
      throw new EffectCompilationError(
        'At least one Effect Listener node is required (entry point).',
      )
    }

    // Effect-specific policy: effects can't invoke other effects.
    const effectRaisers = definition.nodes.effectRaisers ?? []
    if (effectRaisers.length > 0) {
      throw new EffectCompilationError(
        'Effects cannot contain Effect Raiser nodes (effects cannot invoke other effects).',
      )
    }

    // Effect-specific policy: a logic node marked cue-only belongs to cue graphs alone.
    // A logic type this build does not know has no meta entry.
    for (const node of logic) {
      const meta: LogicNodeMeta | undefined = LOGIC_NODE_META[node.logicType]
      if (meta?.cueOnly) {
        throw new EffectCompilationError(
          `Effects cannot contain ${meta.label} nodes ('${node.id}'): only a cue graph holds them.`,
        )
      }
    }

    // Effect-specific policy: duplicate effect listener IDs are not allowed.
    const effectListenerIds = effectListeners.map((l) => l.id)
    const duplicateIds = effectListenerIds.filter((id, i) => effectListenerIds.indexOf(id) !== i)
    if (duplicateIds.length > 0) {
      const uniqueDuplicates = [...new Set(duplicateIds)]
      throw new EffectCompilationError(
        `Duplicate Effect Listener node id(s): ${uniqueDuplicates.join(', ')}.`,
      )
    }

    // Effect-specific policy: must have at least one action or runtime event mechanism.
    if (!actions.length && !eventRaisers.length && !eventListeners.length) {
      throw new EffectCompilationError(
        'Effect must contain at least one action or runtime event node.',
      )
    }

    // Effect-specific extra maps: effect-listener entries and the parameter map.
    const effectListenerMap = new Map(effectListeners.map((listener) => [listener.id, listener]))
    const parameterMap = new Map(parameters.map((variable) => [variable.name, variable]))

    const core = this.buildCompiledCore<TEvent>(
      { events, actions, logic, eventRaisers, eventListeners },
      definition.connections,
      eventDefinitions,
      {
        createError: (message) => new EffectCompilationError(message),
        extraEndpointMaps: [effectListenerMap],
        // Reachability starts from the effect-listener entry points, then system
        // events, then runtime event listeners.
        reachabilityEntryIds: [
          ...effectListeners.map((listener) => listener.id),
          ...events.map((event) => event.id),
          ...eventListeners.map((listener) => listener.id),
        ],
        unreachableSuffix: 'any entry point',
      },
    )

    // Effect-specific policy: an effect re-enters its actions and event raisers within one pass, so
    // a loop through one needs a node in it that waits.
    const raiserIds = eventRaisers.map((raiser) => raiser.id)
    const synchronousIds = new Set([
      ...logic.filter((node) => !logicMayWait(node)).map((node) => node.id),
      ...actions.filter((action) => !actionMayWait(action)).map((action) => action.id),
      ...raiserIds,
    ])
    const reentrantIds = new Set([...actions.map((action) => action.id), ...raiserIds])
    const [loop] = findLoops(definition.connections, synchronousIds, reentrantIds)
    if (loop) {
      throw new EffectCompilationError(`Loop with nothing that waits: ${loop.join(' → ')}`)
    }

    // Effect-specific policy: an effect keeps every variable in its own store and has no cue group.
    const groupScoped = definition.variables?.find((variable) => variable.scope === 'cue-group')
    if (groupScoped) {
      throw new EffectCompilationError(
        `variable '${groupScoped.name}' is scoped to the cue group, which an effect does not have. Scope it to the cue.`,
      )
    }
    const crossScoped = definition.variables?.find((variable) => variable.scope === 'cross-group')
    if (crossScoped) {
      throw new EffectCompilationError(
        `variable '${crossScoped.name}' is shared across cue groups, which an effect has no part in. Scope it to the cue.`,
      )
    }

    return {
      definition,
      eventMap: core.eventMap,
      actionMap: core.actionMap,
      logicMap: core.logicMap,
      effectListenerMap,
      eventRaiserMap: core.eventRaiserMap,
      eventListenerMap: core.eventListenerMap,
      eventDefinitions,
      adjacency: core.adjacency,
      parameters: parameterMap,
    }
  }
}
