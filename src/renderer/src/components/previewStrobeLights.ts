import type { DmxLight, LightingConfiguration } from '../../../photonics-dmx/types'
import { getStrobeLightsInConfig } from '../../../photonics-dmx/helpers/strobeChannelRigInspection'

/** The lights the rig previews mark as strobes, from the strobe group the output drives. */
export interface PreviewStrobeLights {
  /** Every light in the strobe group. */
  ids: ReadonlySet<string>
  /** The strobe-group lights outside the front and back rows, drawn as their own strobes. */
  strobeRow: DmxLight[]
}

export function previewStrobeLights(config: LightingConfiguration): PreviewStrobeLights {
  const strobeLights = getStrobeLightsInConfig(config)
  const rowIds = new Set([...config.frontLights, ...config.backLights].map((light) => light.id))
  return {
    ids: new Set(strobeLights.map((light) => light.id)),
    strobeRow: strobeLights.filter((light) => !rowIds.has(light.id)),
  }
}
