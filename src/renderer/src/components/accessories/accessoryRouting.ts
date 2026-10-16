import { useAtomValue } from 'jotai'
import { lightingPrefsAtom } from '../../atoms'
import type { DmxAccessory } from '../../../../photonics-dmx/types/accessories'
import { WIRE_SENDER_IDS, type WireSenderId } from '../../../../photonics-dmx/types'

/** The wire outputs switched on in Settings. */
export function useEnabledWireOutputs(): WireSenderId[] {
  const config = useAtomValue(lightingPrefsAtom).dmxOutputConfig
  const enabled: Record<WireSenderId, boolean> = {
    sacn: config?.sacnEnabled ?? true,
    artnet: config?.artNetEnabled ?? false,
    enttecpro: config?.enttecProEnabled ?? false,
    opendmx: config?.openDmxEnabled ?? false,
  }
  return WIRE_SENDER_IDS.filter((id) => enabled[id])
}

/**
 * The DMX Adapters choice shows only with two or more adapters enabled. While it is hidden the
 * accessory saves with no routing, so it publishes to every enabled adapter.
 */
export const routingShown = (enabledOutputs: readonly WireSenderId[]): boolean =>
  enabledOutputs.length > 1

/** Whether an accessory publishes to an adapter. No routing publishes to every adapter. */
export const routesTo = (accessory: DmxAccessory, id: WireSenderId): boolean =>
  accessory.outputs === undefined || accessory.outputs.includes(id)

/** The accessory with one adapter switched. Routing to every adapter drops the list. */
export function withOutputToggled(accessory: DmxAccessory, id: WireSenderId): DmxAccessory {
  const current = accessory.outputs ?? [...WIRE_SENDER_IDS]
  const next = current.includes(id) ? current.filter((o) => o !== id) : [...current, id]
  const all = WIRE_SENDER_IDS.every((o) => next.includes(o))
  const { outputs: _dropped, ...rest } = accessory
  return all ? rest : { ...rest, outputs: next }
}
