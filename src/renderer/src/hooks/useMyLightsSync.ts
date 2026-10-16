import { useEffect } from 'react'
import { useSetAtom } from 'jotai'
import { myDmxLightsAtom } from '../atoms'
import { getMyLights } from '../ipcApi'
import { registerIpcListener } from '../utils/ipcHelpers'
import { useLatestGenerationGate } from './useLatestGenerationGate'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import { createLogger } from '../../../shared/logger'

const log = createLogger('useMyLightsSync')

/**
 * Keeps myDmxLightsAtom on the lights main holds, for a pop-out window that edits none. Read on
 * mount, after a restart and whenever the window takes focus, since a save in the main window that
 * touches no rig announces nothing.
 */
export function useMyLightsSync(): void {
  const setMyLights = useSetAtom(myDmxLightsAtom)
  const { nextGeneration, isCurrentGeneration } = useLatestGenerationGate()

  useEffect(() => {
    const read = (): void => {
      const token = nextGeneration()
      getMyLights().then(
        (lights) => {
          if (isCurrentGeneration(token)) setMyLights(lights ?? [])
        },
        (error: unknown) => log.error('Failed to read the configured lights:', error),
      )
    }

    read()
    const stopRestart = registerIpcListener(RENDERER_RECEIVE.CONTROLLERS_RESTARTED, read)
    window.addEventListener('focus', read)
    return () => {
      stopRestart()
      window.removeEventListener('focus', read)
    }
  }, [setMyLights, nextGeneration, isCurrentGeneration])
}
