import { useEffect, useState } from 'react'
import { getYargCueLifetime } from '../../ipcApi'
import { addIpcListener, removeIpcListener } from '../../utils/ipcHelpers'
import { RENDERER_RECEIVE } from '../../../../shared/ipcChannels'
import type { CueLifetimeSchedulePayload } from '../../../../shared/ipcTypes'
import { createLogger } from '../../../../shared/logger'

const log = createLogger('useCueLifetimeCountdown')

/** Whole seconds left until `deadlineMs`, never below zero. Zero means the deadline has passed. */
const secondsUntil = (deadlineMs: number): number =>
  Math.max(0, Math.ceil((deadlineMs - Date.now()) / 1000))

/**
 * What the Max Cue Time line reads for the lighting cue YARG is holding: the seconds left, `next
 * beat` once the time is up and the re-roll waits for a beat, or null when there is nothing to
 * show. The time is up when main says so or when the deadline it sent has passed, since main sends
 * nothing while YARG holds the cue on a keyframe value. Reads the countdown main holds when `live`
 * goes true, follows main's pushes while `live`, and drops what it held when `live` goes false.
 */
export function useCueLifetimeCountdown(live: boolean): string | null {
  const [schedule, setSchedule] = useState<CueLifetimeSchedulePayload | null>(null)
  const [remainingSec, setRemainingSec] = useState<number | null>(null)

  useEffect(() => {
    if (!live) {
      /* eslint-disable react-hooks/set-state-in-effect -- reset on leaving live input */
      setSchedule(null)
      setRemainingSec(null)
      /* eslint-enable react-hooks/set-state-in-effect */
      return
    }
    // A push, or the effect ending, settles the schedule, and the read answers only before either.
    let settled = false
    const handleDeadline = (payload: CueLifetimeSchedulePayload): void => {
      settled = true
      setSchedule(payload.pending || payload.deadlineMs != null ? payload : null)
      setRemainingSec(
        payload.pending || payload.deadlineMs == null ? null : secondsUntil(payload.deadlineMs),
      )
    }
    addIpcListener(RENDERER_RECEIVE.YARG_CUE_LIFETIME_DEADLINE, handleDeadline)
    getYargCueLifetime().then(
      (payload) => {
        if (!settled) handleDeadline(payload)
      },
      (error: unknown) => log.error('Failed to read the max cue time countdown:', error),
    )
    return () => {
      settled = true
      removeIpcListener(RENDERER_RECEIVE.YARG_CUE_LIFETIME_DEADLINE, handleDeadline)
    }
  }, [live])

  // Tick once a second until the deadline passes. Date.now stays out of render (an impure call
  // there is disallowed), so the seconds left are derived here and on each push.
  useEffect(() => {
    if (!schedule || schedule.pending || schedule.deadlineMs == null) return
    const deadline = schedule.deadlineMs
    const id = setInterval(() => {
      const left = secondsUntil(deadline)
      setRemainingSec(left)
      if (left === 0) clearInterval(id)
    }, 1000)
    return () => clearInterval(id)
  }, [schedule])

  if (schedule?.pending || remainingSec === 0) return 'next beat'
  return remainingSec != null ? `${remainingSec}s` : null
}
