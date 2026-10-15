import { atom } from 'jotai'
import type { DmxAccessory } from '../../../photonics-dmx/types/accessories'
import type { AccessoryStateView } from '../../../photonics-dmx/controllers/AccessoryRuntime'

/** The saved DMX accessory list, as main last reported it. */
export const accessoriesAtom = atom<DmxAccessory[]>([])

/** Whether {@link accessoriesAtom} has been read from main, so an empty list means none. */
export const accessoriesLoadedAtom = atom(false)

/** Each enabled accessory's burst state, keyed by id. */
export const accessoryStatesAtom = atom<Record<string, AccessoryStateView>>({})

export function statesById(
  states: readonly AccessoryStateView[],
): Record<string, AccessoryStateView> {
  return Object.fromEntries(states.map((state) => [state.id, state]))
}
