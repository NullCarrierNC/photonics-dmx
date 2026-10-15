import { atom } from 'jotai'
import type { DmxAccessory } from '../../../photonics-dmx/types/accessories'
import type { AccessoryStateView } from '../../../photonics-dmx/controllers/AccessoryRuntime'
import { monotonicNowMs } from '../../../shared/time'

/** The saved DMX accessory list, as main last reported it. */
export const accessoriesAtom = atom<DmxAccessory[]>([])

/** Whether {@link accessoriesAtom} has been read from main, so an empty list means none. */
export const accessoriesLoadedAtom = atom(false)

/** A burst state, with when this window heard it so a countdown can run from it. */
export interface ReceivedAccessoryState extends AccessoryStateView {
  receivedAt: number
}

/** Each enabled accessory's burst state, keyed by id. */
export const accessoryStatesAtom = atom<Record<string, ReceivedAccessoryState>>({})

export function statesById(
  states: readonly AccessoryStateView[],
  receivedAt: number = monotonicNowMs(),
): Record<string, ReceivedAccessoryState> {
  return Object.fromEntries(states.map((state) => [state.id, { ...state, receivedAt }]))
}
