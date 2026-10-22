import { useState } from 'react'
import { getPopOutWindows } from '../ipcApi'
import { onPush, useMainState } from './useMainState'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import type { PopOutWindows } from '../../../shared/ipcTypes'
import { createLogger } from '../../../shared/logger'

const log = createLogger('usePopOutWindows')

const NONE_OPEN: PopOutWindows = { dmxPreview: false, audioPreview: false }

/** Which pop-out windows are open: read once on mount, then followed as they open and close. */
export function usePopOutWindows(): PopOutWindows {
  const [state, setState] = useState<PopOutWindows>(NONE_OPEN)

  useMainState({
    read: getPopOutWindows,
    apply: setState,
    failed: (error) => log.error('Failed to read which pop-out windows are open:', error),
    pushes: [onPush(RENDERER_RECEIVE.POP_OUTS_CHANGED, setState)],
  })

  return state
}
