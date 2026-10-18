import { useCallback, useEffect, useState } from 'react'
import { atom, useSetAtom, useStore } from 'jotai'
import { checkForNotices, getNotices } from '../ipcApi'
import { Pages } from '../types'
import { useGuardedNavigate } from './useGuardedNavigate'
import { registerIpcListener } from '../utils/ipcHelpers'
import { useLatestGenerationGate } from './useLatestGenerationGate'
import { useToast, type ToastType } from './useToast'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import {
  noticeCheckMessage,
  type NoticeCheckResult,
  type NoticesSnapshot,
} from '../../../shared/notices'
import { createLogger } from '../../../shared/logger'

const log = createLogger('useNotices')

/** The website notifications main holds for this build, as it last announced them. */
// Answered until main says otherwise, so the permission dialog never shows before main has spoken.
export const noticesAtom = atom<NoticesSnapshot>({
  enabled: true,
  permissionAnswered: true,
  notices: [],
})

/**
 * Whether this window holds a snapshot main sent: pending until the first read or announcement
 * lands, and failed after a read that failed with nothing newer.
 */
export const noticesLoadAtom = atom<'pending' | 'loaded' | 'failed'>('pending')

const CHECK_TOAST_TYPE: Record<NoticeCheckResult['outcome'], ToastType> = {
  'new': 'info',
  'up-to-date': 'success',
  'failed': 'warning',
  'disabled': 'info',
  'not-asked': 'info',
}

const CHECK_TOAST_MS = 5000

/** Asks main to check for notices now and reports the result in a toast. */
function useNoticeCheck(): () => Promise<void> {
  const { showToast } = useToast()
  const store = useStore()
  return useCallback(() => {
    const toast = (result: NoticeCheckResult): void => {
      // The first-run question shows while this window holds an unanswered snapshot.
      const questionShown = !store.get(noticesAtom).permissionAnswered
      showToast(
        noticeCheckMessage(result, { questionShown }),
        CHECK_TOAST_TYPE[result.outcome],
        CHECK_TOAST_MS,
      )
    }
    return checkForNotices().then(toast, (error: unknown) => {
      log.error('Notice check failed:', error)
      toast({ outcome: 'failed' })
    })
  }, [showToast, store])
}

/** Runs a check for notices now and reports it in a toast. */
export function useCheckForNotices(): { check: () => Promise<void>; checking: boolean } {
  const runCheck = useNoticeCheck()
  const [checking, setChecking] = useState(false)
  const check = useCallback(async () => {
    setChecking(true)
    await runCheck().finally(() => setChecking(false))
  }, [runCheck])
  return { check, checking }
}

/**
 * Keeps noticesAtom on what main holds, and follows the Help menu: Check for Updates shows the
 * Notifications page and, once it shows, checks and ends in a toast. The main window runs it, once.
 */
export function useNoticesSync(): void {
  const setNotices = useSetAtom(noticesAtom)
  const setLoad = useSetAtom(noticesLoadAtom)
  const navigate = useGuardedNavigate()
  const runCheck = useNoticeCheck()
  const { nextGeneration, isCurrentGeneration } = useLatestGenerationGate()

  useEffect(() => {
    const stopChanged = registerIpcListener(RENDERER_RECEIVE.NOTICES_CHANGED, (snapshot) => {
      // An announcement is newer than any read still under way.
      nextGeneration()
      setNotices(snapshot)
      setLoad('loaded')
    })
    const showPageThenCheck = async (): Promise<void> => {
      if (await navigate(Pages.Notifications)) await runCheck()
    }
    const stopOpen = registerIpcListener(
      RENDERER_RECEIVE.NOTICES_OPEN_PAGE,
      () => void showPageThenCheck(),
    )

    // Asked once the listeners are up, since main answers a waiting page request on this read.
    const token = nextGeneration()
    getNotices().then(
      (snapshot) => {
        if (!isCurrentGeneration(token)) return
        setNotices(snapshot)
        setLoad('loaded')
      },
      (error: unknown) => {
        log.error('Failed to read the notices:', error)
        if (isCurrentGeneration(token)) setLoad('failed')
      },
    )

    return () => {
      stopChanged()
      stopOpen()
    }
  }, [setNotices, setLoad, navigate, runCheck, nextGeneration, isCurrentGeneration])
}
