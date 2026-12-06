/**
 * The group weights panel for one cue domain: each enabled group's weight in the domain's random
 * picks, with its share among the enabled groups.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createLogger } from '../../../../shared/logger'
import type { IpcEventChannel } from '../../../../shared/ipcTypes'
import {
  CUE_GROUP_WEIGHT_MAX,
  cueGroupWeightOf,
  defaultCueGroupWeight,
  type CueGroupWeights,
} from '../../../../shared/cueGroupWeights'
import type { CueDomain } from '../../../../services/configuration/cueDomainTypes'
import { getCueGroupWeights, setCueGroupWeights } from '../../ipcApi'
import { addIpcListener, removeIpcListener } from '../../utils/ipcHelpers'
import { useWriteQueue } from '../../hooks/useWriteQueue'
import { persistSetting } from '../../ipc/persistPrefs'
import { DraftNumberField } from '../controls/DraftField'
import { SaveErrorAlert } from '../controls/SaveErrorAlert'
import { CueGroupEnableList } from './CueGroupEnableList'
import type { CueGroupRowData, CueGroupsDomain, CueRowData } from './CueGroupsPanel'

/** The parts of a domain's cue group panel binding the weights panel reads. */
export type CueGroupWeightsSource<G extends CueGroupRowData = CueGroupRowData> = Pick<
  CueGroupsDomain<G, CueRowData>,
  'key' | 'label' | 'getGroups' | 'getEnabled' | 'changedEvent'
>

interface DomainState<G extends CueGroupRowData> {
  groups: G[]
  enabled: string[]
  weights: CueGroupWeights
}

/** Each group's share among `groups`, in whole percent, equal when every weight is 0. */
function chancesOf(groups: readonly string[], weights: CueGroupWeights): Map<string, number> {
  const total = groups.reduce((sum, id) => sum + cueGroupWeightOf(weights, id), 0)
  return new Map(
    groups.map((id) => [
      id,
      Math.round(total === 0 ? 100 / groups.length : (cueGroupWeightOf(weights, id) * 100) / total),
    ]),
  )
}

const weightShare = (percent: number) => `${percent}% of the weight`

/** The share as a chance of winning, for a domain whose pick weights the groups before the cue. */
export const picksShare = (percent: number) => `about ${percent}% of picks`

const canAlwaysWin = () => true

export function CueGroupWeightsPanel<G extends CueGroupRowData>({
  source,
  cueDomain,
  title,
  description,
  shareLabel = weightShare,
  canWin = canAlwaysWin,
}: {
  source: CueGroupWeightsSource<G>
  cueDomain: CueDomain
  title: string
  description: string
  /** How a group's share of the weight reads beside it. */
  shareLabel?: (percent: number) => string
  /**
   * Whether the domain's picks can choose the group. The shares count those groups alone, and
   * every other group reads never picked.
   */
  canWin?: (group: G) => boolean
}): JSX.Element | null {
  const log = useMemo(() => createLogger(`${source.key}-weights`), [source.key])
  const [state, setState] = useState<DomainState<G>>({ groups: [], enabled: [], weights: {} })
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  // The weights main last accepted. Each write is built from them once the one before has landed.
  const saved = useRef<CueGroupWeights>({})
  const { enqueue, pending } = useWriteQueue()

  const read = useCallback(async (): Promise<DomainState<G>> => {
    const [groups, enabled, weights] = await Promise.all([
      source.getGroups(),
      source.getEnabled(),
      getCueGroupWeights(cueDomain),
    ])
    return { groups, enabled, weights }
  }, [source, cueDomain])

  const load = useCallback(
    () =>
      read()
        .then((next) => {
          saved.current = next.weights
          setState(next)
        })
        .catch((error: unknown) => {
          log.error('Failed to load the group weights:', error)
          setLoadError(error instanceof Error ? error.message : 'Failed to load the group weights')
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
    const { changedEvent } = source
    if (!changedEvent) return
    const events: readonly IpcEventChannel[] =
      typeof changedEvent === 'string' ? [changedEvent] : changedEvent
    const onChanged = () => {
      void enqueue(async () => {
        const next = await read()
        saved.current = next.weights
        setState(next)
      }).catch((error: unknown) => log.error('Could not read the group weights again:', error))
    }
    for (const event of events) addIpcListener(event, onChanged)
    return () => {
      for (const event of events) removeIpcListener(event, onChanged)
    }
  }, [source, enqueue, read, log])

  /** Queues a write of the weights `build` makes from the saved ones. */
  const write = (build: (current: CueGroupWeights) => CueGroupWeights): Promise<boolean> =>
    enqueue(async () => {
      setSaveError(null)
      const next = build(saved.current)
      const result = await persistSetting(
        () => setCueGroupWeights(cueDomain, next),
        `the ${source.label} group weights`,
        setSaveError,
      )
      if (result === null) return false
      saved.current = next
      setState((prev) => ({ ...prev, weights: next }))
      return true
    })

  const setWeight = (groupId: string, weight: number) =>
    write((current) => ({ ...current, [groupId]: weight }))

  if (state.groups.length === 0 && !loading && loadError === null) {
    return null
  }

  const enabledGroups = state.groups
    .filter((g) => state.enabled.includes(g.id))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
  const chances = chancesOf(
    enabledGroups.filter(canWin).map((g) => g.id),
    state.weights,
  )
  const shareText = (chance: number | undefined, weight: number) => {
    if (chance === undefined) return 'never picked'
    return weight === 0 ? 'last resort' : shareLabel(chance)
  }
  const busy = pending > 0
  // A group the panel does not list keeps its weight.
  const resetShown = () => {
    const shown = new Set(enabledGroups.map((g) => g.id))
    void write((current) =>
      Object.fromEntries(Object.entries(current).filter(([id]) => !shown.has(id))),
    )
  }
  const allDefault = enabledGroups.every(
    (g) => cueGroupWeightOf(state.weights, g.id) === defaultCueGroupWeight(g.id),
  )

  return (
    <CueGroupEnableList
      title={title}
      description={description}
      loading={loading}
      loadError={loadError}
      onRetryLoad={retryLoad}>
      {enabledGroups.length < 2 ? (
        <p className="text-sm text-gray-500 dark:text-gray-400 italic">
          Enable two or more groups to weight them against each other.
        </p>
      ) : (
        <>
          {enabledGroups.map((group) => {
            const weight = cueGroupWeightOf(state.weights, group.id)
            return (
              <div key={group.id} className="flex items-center gap-3">
                <p className="flex-1 text-sm font-medium text-gray-800 dark:text-gray-200">
                  {group.name}
                </p>
                <DraftNumberField
                  min={0}
                  max={CUE_GROUP_WEIGHT_MAX}
                  step={1}
                  value={weight}
                  onCommit={(next) => setWeight(group.id, next)}
                  disabled={busy}
                  aria-label={`Weight for ${group.name}`}
                  className="w-20 border border-gray-300 dark:border-gray-600 rounded-sm px-2 py-1 text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-white focus:outline-hidden focus:ring-2 focus:ring-blue-500 disabled:opacity-50"
                />
                <span className="w-28 text-xs text-gray-500 dark:text-gray-400 tabular-nums">
                  {shareText(chances.get(group.id), weight)}
                </span>
              </div>
            )
          })}
          <button
            type="button"
            className="px-3 py-1.5 text-sm rounded-md border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50"
            onClick={resetShown}
            disabled={busy || allDefault}>
            Reset to default weights
          </button>
        </>
      )}
      <SaveErrorAlert message={saveError} />
    </CueGroupEnableList>
  )
}
