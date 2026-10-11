/**
 * The Preferred Cue List panel for one domain: entries grouped by cue type, each naming its source
 * group with the percent chance it wins a fresh pick, plus a row to add one.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createLogger } from '../../../../shared/logger'
import type { IpcEventChannel, PreferredCueEntry } from '../../../../shared/ipcTypes'
import { PREFERRED_CUE_TOTAL_MAX } from '../../../../shared/preferredCueList'
import { addIpcListener, removeIpcListener } from '../../utils/ipcHelpers'
import { useWriteQueue } from '../../hooks/useWriteQueue'
import { persistSetting } from '../../ipc/persistPrefs'
import { DraftNumberField } from '../controls/DraftField'
import { SaveErrorAlert } from '../controls/SaveErrorAlert'
import { CueGroupEnableList } from './CueGroupEnableList'
import { AddPreferredCueRow } from './AddPreferredCueRow'
import { entryStatus, groupCuesByType, type PreferredCueGroup } from './preferredCueModel'

type SaveResult = { success?: boolean; error?: string } | void | undefined

/** Everything that differs between one domain's Preferred Cue List and another's. */
export interface PreferredCuesDomain {
  /** Logger scope, and the prefix for element ids. */
  key: string
  title: string
  description: string
  getGroups: () => Promise<PreferredCueGroup[]>
  getEnabled: () => Promise<string[]>
  getDisabled: () => Promise<Record<string, string[]>>
  getPreferred: () => Promise<PreferredCueEntry[]>
  setPreferred: (entries: PreferredCueEntry[]) => Promise<SaveResult>
  /** Broadcast when the domain's groups, disabled cues or Preferred Cue List change. */
  changedEvent?: IpcEventChannel | readonly IpcEventChannel[]
}

interface DomainState {
  groups: PreferredCueGroup[]
  enabled: string[]
  disabled: Record<string, string[]>
  entries: PreferredCueEntry[]
}

const EMPTY_STATE: DomainState = { groups: [], enabled: [], disabled: {}, entries: [] }

const sameEntry = (a: PreferredCueEntry, b: PreferredCueEntry): boolean =>
  a.cueType === b.cueType && a.groupId === b.groupId

const STATUS_LABEL = {
  'missing-group': 'Skipped, group not found',
  'group-off': 'Skipped while the group is disabled',
  'cue-off': 'Skipped while the cue is disabled in this group',
} as const

export function PreferredCuesPanel({
  domain,
  cueTypeExtras,
}: {
  domain: PreferredCuesDomain
  /** Extra settings shown under a cue type's heading, for a domain with per-cue-type options. */
  cueTypeExtras?: (cueType: string) => ReactNode
}): JSX.Element {
  const log = useMemo(() => createLogger(domain.key), [domain.key])
  const [state, setState] = useState<DomainState>(EMPTY_STATE)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [totalErrorByType, setTotalErrorByType] = useState<Record<string, string>>({})
  // The list main last accepted. Each write is built from it once the one before has landed.
  const saved = useRef<PreferredCueEntry[]>([])
  const { enqueue, pending } = useWriteQueue()

  const read = useCallback(async (): Promise<DomainState> => {
    const [groups, enabled, disabled, entries] = await Promise.all([
      domain.getGroups(),
      domain.getEnabled(),
      domain.getDisabled(),
      domain.getPreferred(),
    ])
    return { groups, enabled, disabled, entries }
  }, [domain])

  const load = useCallback(
    () =>
      read()
        .then((next) => {
          saved.current = next.entries
          setState(next)
        })
        .catch((error: unknown) => {
          log.error('Failed to load the Preferred Cue List:', error)
          setLoadError(
            error instanceof Error ? error.message : 'Failed to load the Preferred Cue List',
          )
        })
        .finally(() => setLoading(false)),
    [read, log],
  )

  useEffect(() => {
    void load()
  }, [load])

  const retryLoad = () => {
    setLoading(true)
    setLoadError(null)
    void load()
  }

  // A change elsewhere is read again behind any write in flight.
  useEffect(() => {
    const { changedEvent } = domain
    if (!changedEvent) return
    const events: readonly IpcEventChannel[] =
      typeof changedEvent === 'string' ? [changedEvent] : changedEvent
    const onChanged = () => {
      void enqueue(async () => {
        const next = await read()
        saved.current = next.entries
        setState(next)
      }).catch((error: unknown) => log.error('Could not read the Preferred Cue List again:', error))
    }
    for (const event of events) addIpcListener(event, onChanged)
    return () => {
      for (const event of events) removeIpcListener(event, onChanged)
    }
  }, [domain, enqueue, read, log])

  /** Queues a write of the list `build` makes from the saved one. */
  const write = (build: (current: PreferredCueEntry[]) => PreferredCueEntry[]): Promise<boolean> =>
    enqueue(async () => {
      setSaveError(null)
      const next = build(saved.current)
      const result = await persistSetting(
        () => domain.setPreferred(next),
        'the Preferred Cue List',
        setSaveError,
      )
      if (result === null) return false
      saved.current = next
      setState((prev) => ({ ...prev, entries: next }))
      return true
    })

  const setPercent = (entry: PreferredCueEntry, percent: number): boolean | Promise<boolean> => {
    const others = saved.current
      .filter((e) => e.cueType === entry.cueType && !sameEntry(e, entry))
      .reduce((sum, e) => sum + e.percent, 0)
    if (others + percent > PREFERRED_CUE_TOTAL_MAX) {
      setTotalErrorByType((prev) => ({
        ...prev,
        [entry.cueType]: `${entry.cueType} entries can't add up to more than ${PREFERRED_CUE_TOTAL_MAX}%. This change would make ${others + percent}%.`,
      }))
      return false
    }
    setTotalErrorByType((prev) => {
      const next = { ...prev }
      delete next[entry.cueType]
      return next
    })
    return write((current) => current.map((e) => (sameEntry(e, entry) ? { ...e, percent } : e)))
  }

  const remove = (entry: PreferredCueEntry) =>
    void write((current) => current.filter((e) => !sameEntry(e, entry)))

  const add = (entry: PreferredCueEntry) =>
    write((current) => (current.some((e) => sameEntry(e, entry)) ? current : [...current, entry]))

  const groupName = (id: string) => state.groups.find((g) => g.id === id)?.name ?? id
  const byType = groupCuesByType(state.entries)
  const busy = pending > 0

  return (
    <CueGroupEnableList
      title={domain.title}
      description={domain.description}
      loading={loading}
      loadError={loadError}
      onRetryLoad={retryLoad}>
      {byType.length === 0 ? (
        <p className="text-sm text-gray-500 dark:text-gray-400 italic">
          No preferred cues. Add one below.
        </p>
      ) : null}
      {byType.map(([cueType, entries]) => {
        const live = entries.filter((e) => entryStatus(e, state) === 'live')
        const liveTotal = live.reduce((sum, e) => sum + e.percent, 0)
        const headingId = `${domain.key}-preferred-${cueType}`
        return (
          <section key={cueType} aria-labelledby={headingId} className="space-y-1">
            <div className="flex items-baseline justify-between gap-4">
              <h3 id={headingId} className="font-semibold text-sm text-gray-800 dark:text-gray-200">
                {cueType}
              </h3>
              <span className="text-xs text-gray-500 dark:text-gray-400 tabular-nums">
                {liveTotal}% preferred, {PREFERRED_CUE_TOTAL_MAX - liveTotal}% random
              </span>
            </div>
            {cueTypeExtras ? <div className="pl-4">{cueTypeExtras(cueType)}</div> : null}
            {entries.map((entry) => {
              const status = entryStatus(entry, state)
              const name = groupName(entry.groupId)
              return (
                <div
                  key={entry.groupId}
                  className={`flex items-center gap-3 pl-4 ${status === 'live' ? '' : 'opacity-60'}`}>
                  <p className="flex-1 text-xs text-gray-600 dark:text-gray-400">
                    <span className="font-medium text-gray-800 dark:text-gray-200">
                      {entry.cueType}
                    </span>{' '}
                    from {name}
                    {status === 'live' ? null : (
                      <span className="ml-2 italic">{STATUS_LABEL[status]}</span>
                    )}
                  </p>
                  <DraftNumberField
                    min={0}
                    max={PREFERRED_CUE_TOTAL_MAX}
                    step={1}
                    value={entry.percent}
                    onCommit={(percent) => setPercent(entry, percent)}
                    disabled={busy}
                    aria-label={`Percent for ${entry.cueType} from ${name}`}
                    className="w-20 border border-gray-300 dark:border-gray-600 rounded-sm px-2 py-1 text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-white focus:outline-hidden focus:ring-2 focus:ring-blue-500 disabled:opacity-50"
                  />
                  <span className="text-sm text-gray-600 dark:text-gray-400">%</span>
                  <button
                    type="button"
                    className="px-2 py-1 text-xs rounded-md text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-gray-700 disabled:opacity-50"
                    onClick={() => remove(entry)}
                    disabled={busy}
                    aria-label={`Remove ${entry.cueType} from ${name}`}>
                    Remove
                  </button>
                </div>
              )
            })}
            {totalErrorByType[cueType] ? (
              <p className="pl-4 text-xs text-red-600 dark:text-red-400" role="alert">
                {totalErrorByType[cueType]}
              </p>
            ) : null}
          </section>
        )
      })}
      <AddPreferredCueRow
        idPrefix={`${domain.key}-preferred-add`}
        groups={state.groups}
        enabled={state.enabled}
        disabled={state.disabled}
        entries={state.entries}
        busy={busy}
        onAdd={add}
      />
      <SaveErrorAlert message={saveError} />
    </CueGroupEnableList>
  )
}
