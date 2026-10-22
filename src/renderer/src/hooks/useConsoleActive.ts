import { useState } from 'react'
import { getConsoleActive } from '../ipcApi'
import { onPush, useMainState } from './useMainState'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import { createLogger } from '../../../shared/logger'

const log = createLogger('useConsoleActive')

/**
 * Whether main holds the DMX console open or opening, from whichever page opened it. Seeds from
 * main once on mount and follows each change main announces, and a change wins over a seed that
 * answers after it.
 */
export function useConsoleActive(): boolean {
  const [active, setActive] = useState(false)

  useMainState({
    read: getConsoleActive,
    apply: setActive,
    failed: (err) => log.error('Failed to read whether the DMX console is open', err),
    pushes: [onPush(RENDERER_RECEIVE.CONSOLE_ACTIVE_CHANGED, setActive)],
  })

  return active
}
