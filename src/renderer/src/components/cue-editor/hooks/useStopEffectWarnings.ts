import { useMemo } from 'react'
import type {
  AudioNodeCueDefinition,
  EffectRaiserNode,
  LogicNode,
  NetNodeCueDefinition,
} from '../../../../../photonics-dmx/cues/types/nodeCueTypes'
import { strayStopEffectWarnings } from '../../../../../photonics-dmx/cues/node/cueValueRules'
import type { EditorNode } from '../lib/types'

/** Live warnings for the Stop Effect nodes naming an effect raiser the canvas does not hold. */
export function useStopEffectWarnings(
  nodes: EditorNode[],
  cue: NetNodeCueDefinition | AudioNodeCueDefinition | null,
): { warningNodeIds: Set<string>; warningMessages: string[] } {
  return useMemo(() => {
    if (!cue) return { warningNodeIds: new Set(), warningMessages: [] }
    const payloads = nodes.map((node) => node.data.payload)
    const stray = strayStopEffectWarnings(cue.name, {
      logic: payloads.filter((payload): payload is LogicNode => payload.type === 'logic'),
      effectRaisers: payloads.filter(
        (payload): payload is EffectRaiserNode => payload.type === 'effect-raiser',
      ),
    })
    return {
      warningNodeIds: new Set(stray.map(({ id }) => id)),
      warningMessages: stray.map(({ message }) => message),
    }
  }, [nodes, cue])
}
