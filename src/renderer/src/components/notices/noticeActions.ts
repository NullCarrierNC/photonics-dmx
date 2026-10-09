import { useCallback } from 'react'
import { markNoticeRead, openNoticeLink } from '../../ipcApi'
import { wasRefused } from '../../ipc/ipcResult'
import { useToast } from '../../hooks/useToast'
import { createLogger } from '../../../../shared/logger'

const log = createLogger('noticeActions')

/** Opens a notification's link in the browser, saying so in a toast when main refuses. */
export function useOpenNoticeLink(): (id: number) => Promise<void> {
  const { showToast } = useToast()
  return useCallback(
    async (id) => {
      try {
        const result = await openNoticeLink(id)
        if (wasRefused(result)) showToast("Couldn't open that link.", 'error', 5000)
      } catch (error) {
        log.error('Failed to open a notification link:', error)
        showToast("Couldn't open that link.", 'error', 5000)
      }
    },
    [showToast],
  )
}

/** Marks a notification read. Main announces the change to every window. */
export async function markNotificationRead(id: number): Promise<void> {
  try {
    const result = await markNoticeRead(id)
    if (wasRefused(result)) log.error('Main refused to mark a notification read:', result.error)
  } catch (error) {
    log.error('Failed to mark a notification read:', error)
  }
}
