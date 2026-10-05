import { useEffect, useState } from 'react'
import { getConsoleActive } from '../ipcApi'
import { registerIpcListener } from '../utils/ipcHelpers'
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

  useEffect(() => {
    let seedStale = false
    const stop = registerIpcListener(RENDERER_RECEIVE.CONSOLE_ACTIVE_CHANGED, (next) => {
      seedStale = true
      setActive(next)
    })
    getConsoleActive()
      .then((current) => {
        if (!seedStale) setActive(current)
      })
      .catch((err) => {
        log.error('Failed to read whether the DMX console is open', err)
      })
    return () => {
      seedStale = true
      stop()
    }
  }, [])

  return active
}
