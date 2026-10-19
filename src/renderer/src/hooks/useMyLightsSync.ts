import { useEffect } from 'react'
import { useSetAtom } from 'jotai'
import { myDmxLightsAtom } from '../atoms'
import type { DmxFixture } from '../../../photonics-dmx/types'
import { getMyLights } from '../ipcApi'
import { registerIpcListener } from '../utils/ipcHelpers'
import { useLatestGenerationGate } from './useLatestGenerationGate'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import { createLogger } from '../../../shared/logger'

const log = createLogger('useMyLightsSync')

/**
 * Keeps myDmxLightsAtom on the light templates main holds. Read on mount and after a restart, and
 * replaced by the list main announces whenever it writes them, so a save built from the atom
 * carries what main holds.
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
    const take = (lights: DmxFixture[]): void => {
      nextGeneration()
      setMyLights(lights)
    }

    read()
    const stopRestart = registerIpcListener(RENDERER_RECEIVE.CONTROLLERS_RESTARTED, read)
    const stopChanged = registerIpcListener(RENDERER_RECEIVE.MY_LIGHTS_CHANGED, take)
    return () => {
      stopRestart()
      stopChanged()
    }
  }, [setMyLights, nextGeneration, isCurrentGeneration])
}
