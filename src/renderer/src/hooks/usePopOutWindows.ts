import { useEffect, useState } from 'react'
import { getPopOutWindows } from '../ipcApi'
import { registerIpcListener } from '../utils/ipcHelpers'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import type { PopOutWindows } from '../../../shared/ipcTypes'
import { createLogger } from '../../../shared/logger'

const log = createLogger('usePopOutWindows')

const NONE_OPEN: PopOutWindows = { dmxPreview: false, audioPreview: false }

/** Which pop-out windows are open: read once on mount, then followed as they open and close. */
export function usePopOutWindows(): PopOutWindows {
  const [state, setState] = useState<PopOutWindows>(NONE_OPEN)

  useEffect(() => {
    let changed = false
    const cleanup = registerIpcListener(RENDERER_RECEIVE.POP_OUTS_CHANGED, (next) => {
      changed = true
      setState(next)
    })
    getPopOutWindows().then(
      (current) => {
        if (!changed) setState(current)
      },
      (error: unknown) => log.error('Failed to read which pop-out windows are open:', error),
    )
    return () => {
      changed = true
      cleanup()
    }
  }, [])

  return state
}
