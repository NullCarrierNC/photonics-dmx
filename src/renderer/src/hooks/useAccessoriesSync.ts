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

  useEffect(() => {
    let current = true
    const stopList = registerIpcListener(RENDERER_RECEIVE.ACCESSORIES_CHANGED, (list) => {
      current = false
      setAccessories(list)
      setLoaded(true)
    })
    const stopStates = registerIpcListener(RENDERER_RECEIVE.ACCESSORY_STATES_CHANGED, (states) =>
      setStates(statesById(states)),
    )
    getAccessories().then(
      (list) => {
        if (!current) return
        setAccessories(list)
        setLoaded(true)
      },
      (error: unknown) => log.error('Failed to read the DMX accessories:', error),
    )
    getAccessoryStates().then(
      (states) => setStates(statesById(states)),
      (error: unknown) => log.error('Failed to read the DMX accessory states:', error),
    )
    return () => {
      current = false
      stopList()
      stopStates()
    }
  }, [setAccessories, setLoaded, setStates])
}
