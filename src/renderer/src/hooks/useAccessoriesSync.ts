import { useSetAtom } from 'jotai'
import { getAccessories, getAccessoryStates } from '../ipcApi'
import { onPush, useMainState } from './useMainState'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import {
  accessoriesAtom,
  accessoriesLoadedAtom,
  accessoryStatesAtom,
  statesById,
} from '../state/accessories'
import type { DmxAccessory } from '../../../photonics-dmx/types/accessories'
import type { AccessoryStateView } from '../../../photonics-dmx/controllers/AccessoryRuntime'
import { createLogger } from '../../../shared/logger'

const log = createLogger('useAccessoriesSync')

/** Keeps this window's accessory list and burst states in step with main. */
export function useAccessoriesSync(): void {
  const setAccessories = useSetAtom(accessoriesAtom)
  const setLoaded = useSetAtom(accessoriesLoadedAtom)
  const setStates = useSetAtom(accessoryStatesAtom)

  const takeList = (list: DmxAccessory[]): void => {
    setAccessories(list)
    setLoaded(true)
  }
  const takeStates = (states: AccessoryStateView[]): void => setStates(statesById(states))

  useMainState({
    read: getAccessories,
    apply: takeList,
    failed: (error) => log.error('Failed to read the DMX accessories:', error),
    pushes: [onPush(RENDERER_RECEIVE.ACCESSORIES_CHANGED, takeList)],
  })
  useMainState({
    read: getAccessoryStates,
    apply: takeStates,
    failed: (error) => log.error('Failed to read the DMX accessory states:', error),
    pushes: [onPush(RENDERER_RECEIVE.ACCESSORY_STATES_CHANGED, takeStates)],
  })
}
