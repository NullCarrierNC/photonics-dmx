import { useMemo } from 'react'
import type {
  ActionNode,
  AudioNodeCueDefinition,
  EffectRaiserNode,
  LogicNode,
  NetNodeCueDefinition,
} from '../../../../../photonics-dmx/cues/types/nodeCueTypes'
import {
  drawsOnStrobeGroup,
  strobeGroupReaders,
  strobeGroupWarning,
} from '../../../../../photonics-dmx/cues/node/strobeGroupRule'
import type { EditorNode } from '../lib/types'

/** Live warnings for the nodes that name the strobe group in a cue that is not a strobe cue. */
export function useStrobeGroupWarnings(
  nodes: EditorNode[],
  cue: NetNodeCueDefinition | AudioNodeCueDefinition | null,
): { warningNodeIds: Set<string>; warningMessages: string[] } {
  return useMemo(() => {
    if (!cue || drawsOnStrobeGroup(cue)) return { warningNodeIds: new Set(), warningMessages: [] }
    const payloads = nodes.map((node) => node.data.payload)
    const readers = strobeGroupReaders({
      actions: payloads.filter((payload): payload is ActionNode => payload.type === 'action'),
      logic: payloads.filter((payload): payload is LogicNode => payload.type === 'logic'),
      effectRaisers: payloads.filter(
        (payload): payload is EffectRaiserNode => payload.type === 'effect-raiser',
      ),
    })
    return {
      warningNodeIds: new Set(readers.map((reader) => reader.id)),
      warningMessages: readers.map((reader) => strobeGroupWarning(cue.name, reader.label)),
    }
  }, [nodes, cue])
}
