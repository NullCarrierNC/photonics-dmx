import { useSetAtom } from 'jotai'
import { rb3eListenerEnabledAtom, rb3RunningModeAtom, yargListenerEnabledAtom } from '../atoms'
import { getSystemStatus } from '../ipcApi'
import { onPush, useMainState } from './useMainState'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import { createLogger } from '../../../shared/logger'

const log = createLogger('useListenerEnabledSync')

/**
 * Keeps yargListenerEnabledAtom, rb3eListenerEnabledAtom and rb3RunningModeAtom on what main is
 * running: read on mount and after a restart, then followed from each start and stop main
 * announces. WindowShell runs it once per window beside useAudioEnabledSync, so a switch in any
 * window locks the others.
 */
export function useListenerEnabledSync(): void {
  const setYargEnabled = useSetAtom(yargListenerEnabledAtom)
  const setRb3Enabled = useSetAtom(rb3eListenerEnabledAtom)
  const setRb3Mode = useSetAtom(rb3RunningModeAtom)

  useMainState({
    read: getSystemStatus,
    apply: (status) => {
      if (!status.success) return
      setYargEnabled(status.isYargEnabled)
      setRb3Enabled(status.isRb3Enabled)
      setRb3Mode(status.rb3Mode)
    },
    failed: (error) => log.error('Failed to read which listener is running:', error),
    rereadOn: [RENDERER_RECEIVE.CONTROLLERS_RESTARTED],
    pushes: [
      onPush(RENDERER_RECEIVE.LISTENER_ENABLED_CHANGED, (payload) => {
        if (payload.listener === 'yarg') {
          setYargEnabled(payload.enabled)
        } else {
          setRb3Enabled(payload.enabled)
          setRb3Mode(payload.mode)
        }
      }),
    ],
  })
}
