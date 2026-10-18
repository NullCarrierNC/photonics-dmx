import { useCallback, useEffect, useRef, useState } from 'react'
import { persistSetting } from '../ipc/persistPrefs'
import { createLogger } from '../../../shared/logger'

const log = createLogger('useSecondsSetting')

interface SecondsSettingOptions<R> {
  /** Shown until the stored value loads. */
  initialSeconds: number
  maxSeconds: number
  /** Names the setting in log lines and in the message a refused save shows. */
  what: string
  /** The stored milliseconds, or undefined when main refuses the read. */
  load: () => Promise<number | undefined>
  save: (ms: number) => Promise<R>
  /** The milliseconds a landed save stored. */
  saved: (result: Exclude<R, { success: false }>) => number | undefined
}

export interface SecondsSetting {
  seconds: number
  isLoading: boolean
  /** The read was refused or failed, and `seconds` shows the initial value. */
  loadFailed: boolean
  isSaving: boolean
  saveError: string | null
  /** Saves `value` clamped to whole seconds in range, putting the last value back if refused. */
  commit: (value: number) => Promise<void>
}

/** A setting main stores in milliseconds and a panel edits in whole seconds. */
export function useSecondsSetting<R>(options: SecondsSettingOptions<R>): SecondsSetting {
  const { initialSeconds, maxSeconds, what, load, save, saved } = options
  const [seconds, setSeconds] = useState(initialSeconds)
  const [isLoading, setIsLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const loadStored = useRef(load)

  useEffect(() => {
    const read = async () => {
      try {
        const ms = await loadStored.current()
        if (typeof ms === 'number') {
          setSeconds(Math.round(ms / 1000))
        } else {
          log.error(`Failed to load ${what}: the read was refused`)
          setLoadFailed(true)
        }
      } catch (error) {
        log.error(`Failed to load ${what}:`, error)
        setLoadFailed(true)
      } finally {
        setIsLoading(false)
      }
    }
    void read()
  }, [what])

  const commit = useCallback(
    async (value: number) => {
      if (isSaving) return
      const clamped = Math.max(0, Math.min(maxSeconds, Math.round(value)))
      const previous = seconds
      setSeconds(clamped)
      setSaveError(null)
      setIsSaving(true)
      const result = await persistSetting(() => save(clamped * 1000), what, setSaveError)
      if (result === null) {
        setSeconds(previous)
      } else {
        const ms = saved(result)
        if (typeof ms === 'number') setSeconds(Math.round(ms / 1000))
      }
      setIsSaving(false)
    },
    [isSaving, maxSeconds, save, saved, seconds, what],
  )

  return { seconds, isLoading, loadFailed, isSaving, saveError, commit }
}
