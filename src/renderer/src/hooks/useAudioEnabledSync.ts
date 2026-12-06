import { useSetAtom } from 'jotai'
import { audioListenerEnabledAtom } from '../atoms'
import { getAudioEnabled } from '../ipcApi'
import { onPush, useMainState } from './useMainState'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import { createLogger } from '../../../shared/logger'

const log = createLogger('useAudioEnabledSync')

/**
 * Keeps audioListenerEnabledAtom on what main is running: read on mount and after a restart, which
 * turns audio back on when it was the only input, then followed from each start and stop main
 * announces. WindowShell runs it once per window, so every reader of the atom sees the same answer.
 */
export function useAudioEnabledSync(): void {
  const setAudioEnabled = useSetAtom(audioListenerEnabledAtom)

  useMainState({
    read: getAudioEnabled,
    apply: setAudioEnabled,
    failed: (error) => log.error('Failed to read whether audio is running:', error),
    rereadOn: [RENDERER_RECEIVE.CONTROLLERS_RESTARTED],
    pushes: [
      onPush(RENDERER_RECEIVE.AUDIO_ENABLED_CHANGED, (payload) => setAudioEnabled(payload.enabled)),
    ],
  })
}
