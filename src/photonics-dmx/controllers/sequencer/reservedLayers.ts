import { BLACKOUT_LAYER, MAX_NODE_LAYER } from '../../constants/nodeConstants'

/** A band of layers kept for one use, over every look. */
export interface ReservedLayerBand {
  first: number
  last: number
  /** What the band is for, as a warning about a draw on it names it. */
  use: string
}

/** What the layers over every look are kept for, lowest band first. */
const RESERVED_LAYER_USES = ['starPower', 'handOver', 'strobe', 'blackout'] as const
export type ReservedLayerUse = (typeof RESERVED_LAYER_USES)[number]

/**
 * The layers kept for one use each. The star power cue draws one layer per player, the look
 * hand-over fades a replaced look out over the new one, the strobe cues flash on the top layer a
 * cue draws on, and the sequencer refuses any submission on the blackout's.
 */
export const RESERVED_LAYERS: Readonly<Record<ReservedLayerUse, ReservedLayerBand>> = {
  starPower: { first: 240, last: 243, use: 'star power, one layer per player' },
  handOver: { first: 253, last: 253, use: 'the look hand-over' },
  strobe: { first: MAX_NODE_LAYER, last: MAX_NODE_LAYER, use: 'the strobe cues' },
  blackout: { first: BLACKOUT_LAYER, last: BLACKOUT_LAYER, use: 'the blackout' },
}

/** The use the band holding `layer` is kept for, if any. */
export function reservedLayerUse(layer: number): ReservedLayerUse | undefined {
  return RESERVED_LAYER_USES.find(
    (use) => layer >= RESERVED_LAYERS[use].first && layer <= RESERVED_LAYERS[use].last,
  )
}
