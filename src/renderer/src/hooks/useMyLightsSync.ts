import { useSetAtom } from 'jotai'
import { myDmxLightsAtom } from '../atoms'
import { getMyLights } from '../ipcApi'
import { onPush, useMainState } from './useMainState'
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

  useMainState({
    read: getMyLights,
    apply: (lights) => setMyLights(lights ?? []),
    failed: (error) => log.error('Failed to read the configured lights:', error),
    rereadOn: [RENDERER_RECEIVE.CONTROLLERS_RESTARTED],
    pushes: [onPush(RENDERER_RECEIVE.MY_LIGHTS_CHANGED, setMyLights)],
  })
}
