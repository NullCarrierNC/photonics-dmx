import { useEffect } from 'react'
import { useSetAtom } from 'jotai'
import { getAccessories, getAccessoryStates } from '../ipcApi'
import { registerIpcListener } from '../utils/ipcHelpers'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import {
  accessoriesAtom,
  accessoriesLoadedAtom,
  accessoryStatesAtom,
  statesById,
} from '../state/accessories'
import { createLogger } from '../../../shared/logger'

const log = createLogger('useAccessoriesSync')

/** Keeps this window's accessory list and burst states in step with main. */
export function useAccessoriesSync(): void {
  const setAccessories = useSetAtom(accessoriesAtom)
  const setLoaded = useSetAtom(accessoriesLoadedAtom)
  const setStates = useSetAtom(accessoryStatesAtom)

  // Each first read stands only while main has announced nothing newer.
  useEffect(() => {
    let listCurrent = true
    let statesCurrent = true
    const stopList = registerIpcListener(RENDERER_RECEIVE.ACCESSORIES_CHANGED, (list) => {
      listCurrent = false
      setAccessories(list)
      setLoaded(true)
    })
    const stopStates = registerIpcListener(RENDERER_RECEIVE.ACCESSORY_STATES_CHANGED, (states) => {
      statesCurrent = false
      setStates(statesById(states))
    })
    getAccessories().then(
      (list) => {
        if (!listCurrent) return
        setAccessories(list)
        setLoaded(true)
      },
      (error: unknown) => log.error('Failed to read the DMX accessories:', error),
    )
    getAccessoryStates().then(
      (states) => {
        if (statesCurrent) setStates(statesById(states))
      },
      (error: unknown) => log.error('Failed to read the DMX accessory states:', error),
    )
    return () => {
      listCurrent = false
      statesCurrent = false
      stopList()
      stopStates()
    }
  }, [setAccessories, setLoaded, setStates])
}
