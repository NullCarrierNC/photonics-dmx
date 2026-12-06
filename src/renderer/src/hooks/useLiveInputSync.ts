import { useSetAtom } from 'jotai'
import { liveInputAtom } from '../atoms'
import { getSystemStatus } from '../ipcApi'
import { onPush, useMainState } from './useMainState'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import { createLogger } from '../../../shared/logger'

const log = createLogger('useLiveInputSync')

/**
 * Keeps liveInputAtom on the input main says owns the rig: read on mount and after a restart, then
 * taken from each listener and audio start and stop main announces.
 */
export function useLiveInputSync(): void {
  const setLiveInput = useSetAtom(liveInputAtom)

  useMainState({
    read: getSystemStatus,
    apply: (status) => {
      if (status.success) setLiveInput(status.liveInput)
    },
    failed: (error) => log.error('Failed to read which input owns the rig:', error),
    rereadOn: [RENDERER_RECEIVE.CONTROLLERS_RESTARTED],
    pushes: [
      onPush(RENDERER_RECEIVE.LISTENER_ENABLED_CHANGED, (payload) =>
        setLiveInput(payload.liveInput),
      ),
      onPush(RENDERER_RECEIVE.AUDIO_ENABLED_CHANGED, (payload) => setLiveInput(payload.liveInput)),
    ],
  })
}
