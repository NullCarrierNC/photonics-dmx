/**
 * Reads the graphs and actions of a parsed cue or effect file before validation, for the passes
 * that bring a file onto what this build reads.
 */

export type JsonObject = Record<string, unknown>

/** Whether a parsed value is a JSON object, as opposed to an array, null or a scalar. */
export const isObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** A cue file's cues, or an effect file's effects. */
export function graphsOf(file: JsonObject): JsonObject[] {
  const list = Array.isArray(file.cues)
    ? file.cues
    : Array.isArray(file.effects)
      ? file.effects
      : []
  return list.filter(isObject)
}

/** A graph's name in quotes, or its id when it has no name, for a note. */
export const labelOf = (graph: JsonObject): string =>
  `'${typeof graph.name === 'string' ? graph.name : String(graph.id)}'`

/** The actions of every graph, each with the label of the graph it sits in. */
export function actionsOf(graphs: readonly JsonObject[]): { action: JsonObject; graph: string }[] {
  return graphs.flatMap((graph) => {
    const actions = isObject(graph.nodes) ? graph.nodes.actions : undefined
    return Array.isArray(actions)
      ? actions.filter(isObject).map((action) => ({ action, graph: labelOf(graph) }))
      : []
  })
}
