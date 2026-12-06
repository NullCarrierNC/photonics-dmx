import { useState } from 'react'
import { getConsoleActive } from '../ipcApi'
import { onPush, useMainState } from './useMainState'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import type { ConsoleState } from '../../../shared/ipc/senderTypes'
import { createLogger } from '../../../shared/logger'

const log = createLogger('useConsoleActive')

const CLOSED: ConsoleState = { active: false, rigId: null }

/**
 * The DMX console as main holds it, from whichever page opened it. Seeds from main once on mount
 * and follows each change main announces, and a change wins over a seed that answers after it.
 */
export function useConsoleState(): ConsoleState {
  const [state, setState] = useState<ConsoleState>(CLOSED)

  useMainState({
    read: getConsoleActive,
    apply: setState,
    failed: (err) => log.error('Failed to read whether the DMX console is open', err),
    pushes: [onPush(RENDERER_RECEIVE.CONSOLE_ACTIVE_CHANGED, setState)],
  })

  return state
}

/** Whether main holds the DMX console open or opening. */
export function useConsoleActive(): boolean {
  return useConsoleState().active
}
