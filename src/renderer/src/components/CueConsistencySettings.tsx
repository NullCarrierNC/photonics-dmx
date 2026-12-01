import React, { useState, useEffect, useCallback, useRef } from 'react'
import {
  getCueConsistencyWindow,
  setCueConsistencyWindow,
  getCueGroupSelectionMode,
  setCueGroupSelectionMode,
  getRb3CueGroupSelectionMode,
  setRb3CueGroupSelectionMode,
  getYargMotionGroupSelectionMode,
  setYargMotionGroupSelectionMode,
  getAudioMotionGroupSelectionMode,
  setAudioMotionGroupSelectionMode,
  getMotionCueMinHoldMs,
  setMotionCueMinHoldMs,
  getAudioMotionCueMinHoldMs,
  setAudioMotionCueMinHoldMs,
  getMotionCueProbabilityPercent,
  setMotionCueProbabilityPercent,
  getAudioMotionCueProbabilityPercent,
  setAudioMotionCueProbabilityPercent,
  getRb3MotionGroupSelectionMode,
  setRb3MotionGroupSelectionMode,
  getRb3MotionCueProbabilityPercent,
  setRb3MotionCueProbabilityPercent,
  getRb3MotionCueMinHoldMs,
  setRb3MotionCueMinHoldMs,
  getRb3MotionCueDuration,
  setRb3MotionCueDuration,
  getRb3LightingSwitchTimer,
  setRb3LightingSwitchTimer,
} from '../ipcApi'
import {
  BoundedNumberField,
  ProbabilitySlider,
  SelectionModeField,
  SwitchTimerRangeField,
} from './CueConsistencySettings/fields'
import { useProbabilitySaver } from './CueConsistencySettings/useProbabilitySaver'
import YargCueLifetimeField from './YargCueLifetimeField'
import { useWriteQueue } from '../hooks/useWriteQueue'
import { createLogger } from '../../../shared/logger'
import type { IpcErrorResult } from '../../../shared/ipcTypes'
import {
  CUE_CONSISTENCY_WINDOW_MS_DEFAULT,
  CUE_CONSISTENCY_WINDOW_MS_MAX,
  CUE_CONSISTENCY_WINDOW_MS_MIN,
  clampCueConsistencyWindowMs,
} from '../../../shared/cueConsistencyWindow'
import { RB3_SWITCH_TIMER_SEC_MAX, RB3_SWITCH_TIMER_SEC_MIN } from '../../../shared/rb3SwitchTimer'

const log = createLogger('CueConsistencySettings')

const MIN_HOLD_HELP =
  'Minimum time to hold a motion cue after it starts. Prevents thrashing if the lighting cue flip-flops very rapidly.'

const BLOCK_HEADING_CLASS = 'text-base font-semibold text-gray-800 dark:text-gray-200'

const NUMBER_FIELD_CLASS =
  'w-32 px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md shadow-xs bg-white dark:bg-gray-700 text-gray-900 dark:text-white focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 disabled:opacity-50 disabled:cursor-not-allowed'

type CueGroupSelectionMode = 'oncePerSong' | 'withinSong'
type MotionGroupSelectionMode = 'oncePerSong' | 'perCueChange' | 'none'
type MinHoldAnswer = Awaited<ReturnType<typeof setMotionCueMinHoldMs>>

/** An RB3 switch timer's random range, in seconds. */
type SwitchTimerRange = { min: number; max: number }
type SwitchTimerAnswer = Awaited<ReturnType<typeof setRb3MotionCueDuration>>
/** The settings the panel reads, so a failed read marks its own field. */
type Setting =
  | 'window'
  | 'mode'
  | 'rb3Mode'
  | 'yargMotionMode'
  | 'audioMotionMode'
  | 'rb3MotionMode'
  | 'minHold'
  | 'audioMinHold'
  | 'rb3MinHold'
  | 'yargProbability'
  | 'audioProbability'
  | 'rb3Probability'
  | 'rb3Duration'
  | 'rb3LightingTimer'

export interface CueConsistencySettingsProps {
  /** When false, the motion controls are disabled (global Motion master off). Lighting ones are not. */
  motionGloballyEnabled?: boolean
}

const CueConsistencySettings: React.FC<CueConsistencySettingsProps> = ({
  motionGloballyEnabled = true,
}) => {
  const [consistencyWindow, setConsistencyWindow] = useState(CUE_CONSISTENCY_WINDOW_MS_DEFAULT)
  /** The window the main process last confirmed, which a refused write falls back to. */
  const savedConsistencyWindow = useRef(CUE_CONSISTENCY_WINDOW_MS_DEFAULT)
  const [selectionMode, setSelectionMode] = useState<CueGroupSelectionMode>('withinSong')
  const [rb3SelectionMode, setRb3SelectionMode] = useState<CueGroupSelectionMode>('withinSong')
  const [yargMotionSelectionMode, setYargMotionSelectionModeState] =
    useState<MotionGroupSelectionMode>('perCueChange')
  const [audioMotionSelectionMode, setAudioMotionSelectionModeState] =
    useState<MotionGroupSelectionMode>('perCueChange')
  const [motionMinHoldMs, setMotionMinHoldMsState] = useState(5000)
  const [audioMotionMinHoldMs, setAudioMotionMinHoldMsState] = useState(5000)
  const [yargMotionProbability, setYargMotionProbability] = useState(50)
  const [audioMotionProbability, setAudioMotionProbability] = useState(50)
  const [rb3MotionSelectionMode, setRb3MotionSelectionModeState] =
    useState<MotionGroupSelectionMode>('perCueChange')
  const [rb3MotionProbability, setRb3MotionProbability] = useState(50)
  const [rb3MotionMinHoldMs, setRb3MotionMinHoldMsState] = useState(5000)
  const [rb3MotionDuration, setRb3MotionDuration] = useState<SwitchTimerRange>({ min: 5, max: 20 })
  const [rb3LightingTimer, setRb3LightingTimer] = useState<SwitchTimerRange>({ min: 5, max: 20 })
  const [isLoading, setIsLoading] = useState(true)
  const [notLoaded, setNotLoaded] = useState<ReadonlySet<Setting>>(new Set())
  // A change made while another field is saving still reaches main once that save lands.
  const { enqueue: queueWrite, pending: pendingWrites } = useWriteQueue()
  const isSaving = pendingWrites > 0

  const yargProbability = useProbabilitySaver(
    setMotionCueProbabilityPercent,
    getMotionCueProbabilityPercent,
    setYargMotionProbability,
    'YARG motion probability',
  )
  const audioProbability = useProbabilitySaver(
    setAudioMotionCueProbabilityPercent,
    getAudioMotionCueProbabilityPercent,
    setAudioMotionProbability,
    'audio motion probability',
  )
  const rb3Probability = useProbabilitySaver(
    setRb3MotionCueProbabilityPercent,
    getRb3MotionCueProbabilityPercent,
    setRb3MotionProbability,
    'RB3 motion probability',
  )
  const { seed: seedYargProbability } = yargProbability
  const { seed: seedAudioProbability } = audioProbability
  const { seed: seedRb3Probability } = rb3Probability

  useEffect(() => {
    const load = async () => {
      const [
        windowRead,
        modeRead,
        yargMotionRead,
        audioMotionRead,
        minHoldRead,
        yargProbabilityRead,
        audioProbabilityRead,
        rb3MotionRead,
        rb3ProbabilityRead,
        rb3MinHoldRead,
        rb3DurationRead,
        rb3ModeRead,
        rb3LightingTimerRead,
        audioMinHoldRead,
      ] = await Promise.allSettled([
        getCueConsistencyWindow(),
        getCueGroupSelectionMode(),
        getYargMotionGroupSelectionMode(),
        getAudioMotionGroupSelectionMode(),
        getMotionCueMinHoldMs(),
        getMotionCueProbabilityPercent(),
        getAudioMotionCueProbabilityPercent(),
        getRb3MotionGroupSelectionMode(),
        getRb3MotionCueProbabilityPercent(),
        getRb3MotionCueMinHoldMs(),
        getRb3MotionCueDuration(),
        getRb3CueGroupSelectionMode(),
        getRb3LightingSwitchTimer(),
        getAudioMotionCueMinHoldMs(),
      ])
      const failed = new Set<Setting>()
      /** Applies one read's answer, or records its setting as not loaded. */
      function take<V>(
        setting: Setting,
        read: PromiseSettledResult<({ success: true } & V) | IpcErrorResult>,
        apply: (answer: V) => void,
      ): void {
        if (read.status === 'fulfilled') {
          const answer = read.value
          if (answer.success) {
            apply(answer)
            return
          }
          log.error(`Failed to load ${setting}:`, answer.error)
        } else {
          log.error(`Failed to load ${setting}:`, read.reason)
        }
        failed.add(setting)
      }
      take('window', windowRead, ({ windowMs }) => {
        setConsistencyWindow(windowMs)
        savedConsistencyWindow.current = windowMs
      })
      take('mode', modeRead, ({ mode }) => setSelectionMode(mode))
      take('rb3Mode', rb3ModeRead, ({ mode }) => setRb3SelectionMode(mode))
      take('yargMotionMode', yargMotionRead, ({ mode }) => setYargMotionSelectionModeState(mode))
      take('audioMotionMode', audioMotionRead, ({ mode }) => setAudioMotionSelectionModeState(mode))
      take('rb3MotionMode', rb3MotionRead, ({ mode }) => setRb3MotionSelectionModeState(mode))
      take('minHold', minHoldRead, ({ minHoldMs }) => setMotionMinHoldMsState(minHoldMs))
      take('audioMinHold', audioMinHoldRead, ({ minHoldMs }) =>
        setAudioMotionMinHoldMsState(minHoldMs),
      )
      take('rb3MinHold', rb3MinHoldRead, ({ minHoldMs }) => setRb3MotionMinHoldMsState(minHoldMs))
      take('yargProbability', yargProbabilityRead, ({ percent }) => {
        setYargMotionProbability(percent)
        seedYargProbability(percent)
      })
      take('audioProbability', audioProbabilityRead, ({ percent }) => {
        setAudioMotionProbability(percent)
        seedAudioProbability(percent)
      })
      take('rb3Probability', rb3ProbabilityRead, ({ percent }) => {
        setRb3MotionProbability(percent)
        seedRb3Probability(percent)
      })
      take('rb3Duration', rb3DurationRead, ({ min, max }) => setRb3MotionDuration({ min, max }))
      take('rb3LightingTimer', rb3LightingTimerRead, ({ min, max }) =>
        setRb3LightingTimer({ min, max }),
      )
      setNotLoaded(failed)
      setIsLoading(false)
    }

    void load()
  }, [seedYargProbability, seedAudioProbability, seedRb3Probability])

  const handleConsistencyWindowChange = useCallback(
    (value: number) => {
      const newValue = clampCueConsistencyWindowMs(value)
      setConsistencyWindow(newValue)

      return queueWrite(async () => {
        try {
          const result = await setCueConsistencyWindow(newValue)
          if (result.success) {
            setConsistencyWindow(result.windowMs)
            savedConsistencyWindow.current = result.windowMs
          } else {
            log.error('Failed to save consistency window:', result.error)
            setConsistencyWindow(savedConsistencyWindow.current)
          }
        } catch (error) {
          log.error('Failed to save consistency window:', error)
          setConsistencyWindow(savedConsistencyWindow.current)
        }
      })
    },
    [queueWrite],
  )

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

  const handleMotionMinHoldChange = (value: number): Promise<void> =>
    saveMinHold(
      value,
      setMotionMinHoldMsState,
      setMotionCueMinHoldMs,
      getMotionCueMinHoldMs,
      'YARG motion min hold',
    )

  const handleAudioMinHoldChange = (value: number): Promise<void> =>
    saveMinHold(
      value,
      setAudioMotionMinHoldMsState,
      setAudioMotionCueMinHoldMs,
      getAudioMotionCueMinHoldMs,
      'audio motion min hold',
    )

  const handleRb3MinHoldChange = (value: number): Promise<void> =>
    saveMinHold(
      value,
      setRb3MotionMinHoldMsState,
      setRb3MotionCueMinHoldMs,
      getRb3MotionCueMinHoldMs,
      'RB3 motion min hold',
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

  const handleRb3DurationChange = (min: number, max: number): Promise<void> =>
    saveSwitchTimer(
      { min, max },
      setRb3MotionDuration,
      setRb3MotionCueDuration,
      getRb3MotionCueDuration,
      'RB3 motion switch timer',
    )

  const handleRb3LightingTimerChange = (min: number, max: number): Promise<void> =>
    saveSwitchTimer(
      { min, max },
      setRb3LightingTimer,
      setRb3LightingSwitchTimer,
      getRb3LightingSwitchTimer,
      'RB3 lighting switch timer',
    )

  return (
    <div className="bg-white dark:bg-gray-800 rounded-lg shadow-md p-6 dark:border-gray-700">
      <h2 className="text-xl font-semibold mb-4 border-b pb-2 text-gray-800 dark:text-gray-200 border-gray-200 dark:border-gray-600">
        Cue Consistency Settings
      </h2>
      <p className="text-sm text-gray-600 dark:text-gray-400 mb-6">
        Defines a window where a specific cue implementation will get re-used instead of randomized.
        Consider a song that switches back and forth between Cool Auto and Dischord very quickly: it
        would look a bit weird if the lights used radically different effects every time it swapped
        back and forth within a few seconds. To avoid this, the cue consistency window gets applied.
        Any cue changes within that period will use the previous instance of that cue instead of
        randomly selecting a new one. With &quot;Once Per Song&quot;, the cue group is chosen when
        the song starts and stays fixed for the entire song.
      </p>

      <div className="space-y-8">
        <section aria-labelledby="cue-settings-yarg" className="space-y-4">
          <h3 id="cue-settings-yarg" className={BLOCK_HEADING_CLASS}>
            YARG
          </h3>
          <SelectionModeField
            id="cue-group-selection-mode"
            label="Cue Group Selection Mode"
            value={selectionMode}
            options={[
              { value: 'withinSong', label: 'Within a Song' },
              { value: 'oncePerSong', label: 'Once Per Song' },
            ]}
            help="Within a Song: the cue group can change among enabled groups during the song (subject to the consistency window). Once Per Song: the group is chosen when the song starts and remains fixed for that song."
            disabled={isLoading || isSaving}
            notLoaded={notLoaded.has('mode')}
            onChange={(mode) =>
              void saveMode(
                mode as CueGroupSelectionMode,
                selectionMode,
                setSelectionMode,
                setCueGroupSelectionMode,
                'cue group selection mode',
              )
            }
          />
          <BoundedNumberField
            id="consistency-window"
            label="Consistency Window"
            value={consistencyWindow}
            min={CUE_CONSISTENCY_WINDOW_MS_MIN}
            max={CUE_CONSISTENCY_WINDOW_MS_MAX}
            step={100}
            unit="milliseconds"
            placeholder={String(CUE_CONSISTENCY_WINDOW_MS_DEFAULT)}
            help={`Set to 0 to pick a new group every time a cue comes back. Default is ${CUE_CONSISTENCY_WINDOW_MS_DEFAULT}ms (${CUE_CONSISTENCY_WINDOW_MS_DEFAULT / 1000} seconds). Maximum is 300000ms (5 minutes).`}
            disabled={isLoading || isSaving}
            notLoaded={notLoaded.has('window')}
            onCommit={(value) => void handleConsistencyWindowChange(value)}
          />
          <YargCueLifetimeField className={NUMBER_FIELD_CLASS} />
          <SelectionModeField
            id="yarg-motion-group-selection-mode"
            label="YARG motion cue selection mode"
            value={yargMotionSelectionMode}
            options={[
              { value: 'perCueChange', label: 'Per Lighting Cue Change' },
              { value: 'oncePerSong', label: 'Once Per Song' },
              { value: 'none', label: 'No Motion Cues' },
            ]}
            help="Controls when a new motion cue is triggered in YARG mode."
            disabled={isLoading || isSaving || !motionGloballyEnabled}
            notLoaded={notLoaded.has('yargMotionMode')}
            onChange={(mode) =>
              void saveMode(
                mode as MotionGroupSelectionMode,
                yargMotionSelectionMode,
                setYargMotionSelectionModeState,
                setYargMotionGroupSelectionMode,
                'YARG motion group selection mode',
              )
            }
          />
          <ProbabilitySlider
            id="yarg-motion-probability"
            label="YARG motion cue probability"
            value={yargMotionProbability}
            help="Chance that a motion cue will play when a new YARG lighting cue starts. At 100% a motion cue is always picked; at 0% motion is suppressed and fixtures return to their home position. Manual motion selection always plays regardless of this value."
            disabled={isLoading || !motionGloballyEnabled}
            notLoaded={notLoaded.has('yargProbability')}
            onChange={yargProbability.onChange}
            onCommit={yargProbability.onCommit}
          />
          <BoundedNumberField
            id="motion-min-hold-ms"
            label="YARG motion cue minimum hold time"
            value={motionMinHoldMs}
            min={0}
            max={600000}
            step={100}
            unit="milliseconds"
            placeholder="5000"
            help={`${MIN_HOLD_HELP} Changes faster than this value will be ignored, and the next change will be used.`}
            disabled={isLoading || isSaving || !motionGloballyEnabled}
            notLoaded={notLoaded.has('minHold')}
            onCommit={(value) => void handleMotionMinHoldChange(value)}
          />
        </section>

        <section aria-labelledby="cue-settings-rb3" className="space-y-4">
          <h3 id="cue-settings-rb3" className={BLOCK_HEADING_CLASS}>
            RB3
          </h3>
          <SelectionModeField
            id="rb3-cue-group-selection-mode"
            label="RB3 Cue Group Selection Mode"
            value={rb3SelectionMode}
            options={[
              { value: 'withinSong', label: 'Within a Song' },
              { value: 'oncePerSong', label: 'Once Per Song' },
            ]}
            help="RB3 has no cue-change signal, so the lighting group rotates on a switch timer instead. Within a Song: the group rotates among the enabled RB3 groups as the timer fires. Once Per Song: one group is picked when the song starts and held for the whole song. Applies to RB3 cue mode only."
            disabled={isLoading || isSaving}
            notLoaded={notLoaded.has('rb3Mode')}
            onChange={(mode) =>
              void saveMode(
                mode as CueGroupSelectionMode,
                rb3SelectionMode,
                setRb3SelectionMode,
                setRb3CueGroupSelectionMode,
                'RB3 cue group selection mode',
              )
            }
          />
          <SwitchTimerRangeField
            id="rb3-lighting-switch-timer"
            label="RB3 lighting switch timer (random range)"
            upperLabel="RB3 lighting switch timer upper bound"
            min={rb3LightingTimer.min}
            max={rb3LightingTimer.max}
            help="The next RB3 lighting group change is scheduled a random time within this range. Default 5 to 20 s."
            disabled={isLoading || isSaving || rb3SelectionMode === 'oncePerSong'}
            notLoaded={notLoaded.has('rb3LightingTimer')}
            onCommit={(min, max) => void handleRb3LightingTimerChange(min, max)}
          />
          <SelectionModeField
            id="rb3-motion-group-selection-mode"
            label="RB3 motion cue selection mode"
            value={rb3MotionSelectionMode}
            options={[
              { value: 'perCueChange', label: 'Per Light-1 Change (on the switch timer)' },
              { value: 'oncePerSong', label: 'Once Per Song' },
              { value: 'none', label: 'No RB3 Motion Cues' },
            ]}
            help="RB3 has no beat, so a new motion cue is chosen on a Light-1 state change once the switch timer below has elapsed."
            disabled={isLoading || isSaving || !motionGloballyEnabled}
            notLoaded={notLoaded.has('rb3MotionMode')}
            onChange={(mode) =>
              void saveMode(
                mode as MotionGroupSelectionMode,
                rb3MotionSelectionMode,
                setRb3MotionSelectionModeState,
                setRb3MotionGroupSelectionMode,
                'RB3 motion group selection mode',
              )
            }
          />
          <ProbabilitySlider
            id="rb3-motion-probability"
            label="RB3 motion cue probability"
            value={rb3MotionProbability}
            help="Chance that a motion cue is picked when the RB3 motion switch timer fires. At 0% motion is suppressed. Manual motion selection always plays regardless of this value."
            disabled={isLoading || !motionGloballyEnabled}
            notLoaded={notLoaded.has('rb3Probability')}
            onChange={rb3Probability.onChange}
            onCommit={rb3Probability.onCommit}
          />
          <SwitchTimerRangeField
            id="rb3-motion-duration"
            label="RB3 motion switch timer (random range)"
            upperLabel="RB3 motion switch timer upper bound"
            min={rb3MotionDuration.min}
            max={rb3MotionDuration.max}
            help="The next RB3 motion switch is scheduled a random time within this range. Default 5 to 20 s."
            disabled={isLoading || isSaving || !motionGloballyEnabled}
            notLoaded={notLoaded.has('rb3Duration')}
            onCommit={(min, max) => void handleRb3DurationChange(min, max)}
          />
          <BoundedNumberField
            id="rb3-motion-min-hold-ms"
            label="RB3 motion cue minimum hold time"
            value={rb3MotionMinHoldMs}
            min={0}
            max={600000}
            step={100}
            unit="milliseconds"
            placeholder="5000"
            help="Floor on how soon a switch can re-pick, independent of the switch timer above."
            disabled={isLoading || isSaving || !motionGloballyEnabled}
            notLoaded={notLoaded.has('rb3MinHold')}
            onCommit={(value) => void handleRb3MinHoldChange(value)}
          />
        </section>

        <section aria-labelledby="cue-settings-audio" className="space-y-4">
          <h3 id="cue-settings-audio" className={BLOCK_HEADING_CLASS}>
            Audio
          </h3>
          <SelectionModeField
            id="audio-motion-group-selection-mode"
            label="Audio motion cue selection mode"
            value={audioMotionSelectionMode}
            options={[
              { value: 'perCueChange', label: 'Per Lighting Cue Change' },
              { value: 'oncePerSong', label: 'Once Per Song' },
              { value: 'none', label: 'No Audio Motion Cues' },
            ]}
            help="Controls when a new motion cue is triggered in audio mode."
            disabled={isLoading || isSaving || !motionGloballyEnabled}
            notLoaded={notLoaded.has('audioMotionMode')}
            onChange={(mode) =>
              void saveMode(
                mode as MotionGroupSelectionMode,
                audioMotionSelectionMode,
                setAudioMotionSelectionModeState,
                setAudioMotionGroupSelectionMode,
                'audio motion group selection mode',
              )
            }
          />
          <ProbabilitySlider
            id="audio-motion-probability"
            label="Audio motion cue probability"
            value={audioMotionProbability}
            help="Chance that a motion cue will play when the primary audio cue changes. At 100% a motion cue is always picked; at 0% motion is suppressed and fixtures return to their home position. Manual motion selection always plays regardless of this value."
            disabled={isLoading || !motionGloballyEnabled}
            notLoaded={notLoaded.has('audioProbability')}
            onChange={audioProbability.onChange}
            onCommit={audioProbability.onCommit}
          />
          <BoundedNumberField
            id="audio-motion-min-hold-ms"
            label="Audio motion cue minimum hold time"
            value={audioMotionMinHoldMs}
            min={0}
            max={600000}
            step={100}
            unit="milliseconds"
            placeholder="5000"
            help={`${MIN_HOLD_HELP} A lighting cue change during the hold picks a new motion cue once the hold ends. Audio game mode ignores the hold.`}
            disabled={isLoading || isSaving || !motionGloballyEnabled}
            notLoaded={notLoaded.has('audioMinHold')}
            onCommit={(value) => void handleAudioMinHoldChange(value)}
          />
        </section>
      </div>
    </div>
  )
}

export default CueConsistencySettings
