/**
 * Saving for the cue consistency panel's mode selects, hold times and RB3 switch timers.
 *
 * Each shows the new value at once and saves it once any write before it has landed. A refused
 * mode puts the previous one back, and a refused hold time or switch timer shows what main stored.
 */
import { useCallback } from 'react'
import type { setMotionCueMinHoldMs, setRb3MotionCueDuration } from '../../ipcApi'
import type { WriteQueue } from '../../hooks/useWriteQueue'
import { createLogger } from '../../../../shared/logger'
import {
  RB3_SWITCH_TIMER_SEC_MAX,
  RB3_SWITCH_TIMER_SEC_MIN,
} from '../../../../shared/rb3SwitchTimer'

const log = createLogger('CueConsistencySettings')

type MinHoldAnswer = Awaited<ReturnType<typeof setMotionCueMinHoldMs>>

/** An RB3 switch timer's random range, in seconds. */
export type SwitchTimerRange = { min: number; max: number }
type SwitchTimerAnswer = Awaited<ReturnType<typeof setRb3MotionCueDuration>>

export function useQueuedSavers(queueWrite: WriteQueue['enqueue']) {
  /**
   * Applies a chosen mode, saves it once any write before it has landed, and puts the previous one
   * back when the save is refused.
   */
  function saveMode<T extends string>(
    next: T,
    previous: T,
    apply: (value: T) => void,
    save: (value: T) => Promise<{ success: boolean; error?: string }>,
    what: string,
  ): Promise<void> {
    apply(next)
    return queueWrite(async () => {
      try {
        const result = await save(next)
        if (result.success) {
          apply(next)
        } else {
          log.error(`Failed to save ${what}:`, result.error)
          apply(previous)
        }
      } catch (error) {
        log.error(`Failed to save ${what}:`, error)
        apply(previous)
      }
    })
  }

  /**
   * Shows a hold time at once, saves it once any write before it has landed, and shows what main
   * stored when the save is refused or throws.
   */
  const saveMinHold = useCallback(
    (
      value: number,
      apply: (ms: number) => void,
      save: (ms: number) => Promise<MinHoldAnswer>,
      read: () => Promise<MinHoldAnswer>,
      what: string,
    ): Promise<void> => {
      const newValue = Math.max(0, Math.min(600000, value))
      apply(newValue)
      const showStored = async (): Promise<void> => {
        try {
          const reload = await read()
          if (reload.success && typeof reload.minHoldMs === 'number') apply(reload.minHoldMs)
        } catch (reloadError) {
          log.error(`Failed to re-read ${what}:`, reloadError)
        }
      }
      return queueWrite(async () => {
        try {
          const result = await save(newValue)
          if (result.success && typeof result.minHoldMs === 'number') {
            apply(result.minHoldMs)
          } else if (!result.success) {
            log.error(`Failed to save ${what}:`, result.error)
            await showStored()
          }
        } catch (error) {
          log.error(`Failed to save ${what}:`, error)
          await showStored()
        }
      })
    },
    [queueWrite],
  )

  /**
   * Shows a switch timer range at once, saves it once any write before it has landed, and shows
   * what main stored when the save is refused or throws.
   */
  const saveSwitchTimer = useCallback(
    (
      range: SwitchTimerRange,
      apply: (range: SwitchTimerRange) => void,
      save: (range: SwitchTimerRange) => Promise<SwitchTimerAnswer>,
      read: () => Promise<SwitchTimerAnswer>,
      what: string,
    ): Promise<void> => {
      const clamp = (sec: number): number =>
        Math.max(RB3_SWITCH_TIMER_SEC_MIN, Math.min(RB3_SWITCH_TIMER_SEC_MAX, sec))
      const next = { min: clamp(range.min), max: clamp(range.max) }
      apply(next)
      const showStored = async (): Promise<void> => {
        try {
          const reload = await read()
          if (reload.success) apply({ min: reload.min, max: reload.max })
        } catch (reloadError) {
          log.error(`Failed to re-read ${what}:`, reloadError)
        }
      }
      return queueWrite(async () => {
        try {
          const result = await save(next)
          if (result.success && typeof result.min === 'number' && typeof result.max === 'number') {
            apply({ min: result.min, max: result.max })
          } else if (!result.success) {
            log.error(`Failed to save ${what}:`, result.error)
            await showStored()
          }
        } catch (error) {
          log.error(`Failed to save ${what}:`, error)
          await showStored()
        }
      })
    },
    [queueWrite],
  )

  return { saveMode, saveMinHold, saveSwitchTimer }
}
