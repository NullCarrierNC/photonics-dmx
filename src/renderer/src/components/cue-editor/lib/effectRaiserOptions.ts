import type { EditorNode } from './types'
import type { EffectRaiserNode } from '../../../../../photonics-dmx/cues/types/nodeCueTypes'

/** One effect raiser a Stop Effect node can name: its id, shown with its label and effect. */
export interface EffectRaiserOption {
  value: string
  label: string
}

/** The effect raisers of the open graph, in canvas order, as options for a Stop Effect node. */
export function effectRaiserOptions(nodes: readonly EditorNode[]): EffectRaiserOption[] {
  return nodes
    .filter((node) => node.data.kind === 'effect-raiser')
    .map((node) => {
      const raiser = node.data.payload as EffectRaiserNode
      const name = node.data.label || raiser.label || raiser.id
      const effect = node.data.effectName || raiser.effectId
      const parts = [name !== raiser.id ? `${name} (${raiser.id})` : name]
      if (effect && effect !== name) parts.push(effect)
      return { value: raiser.id, label: parts.join(': ') }
    })
}
