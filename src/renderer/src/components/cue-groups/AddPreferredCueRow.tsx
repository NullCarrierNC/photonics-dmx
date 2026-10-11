import React, { useState } from 'react'
import type { PreferredCueEntry } from '../../../../shared/ipcTypes'
import { DraftNumberField } from '../controls/DraftField'
import {
  addableCueTypes,
  addableGroups,
  headroomFor,
  type PreferredCueContext,
} from './preferredCueModel'

/** The percent a new entry starts at, when its cue type has that much left. */
const NEW_ENTRY_PERCENT = 50

const LABEL_CLASS = 'block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1'
const INPUT_CLASS =
  'px-2 py-1 text-sm border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-white focus:outline-hidden focus:ring-2 focus:ring-blue-500 disabled:opacity-50'

interface AddPreferredCueRowProps extends PreferredCueContext {
  idPrefix: string
  entries: PreferredCueEntry[]
  busy: boolean
  /** Answers whether the entry was saved. */
  onAdd: (entry: PreferredCueEntry) => Promise<boolean>
}

/** Picks a cue type, then a group serving it, then the percent, and adds the entry. */
export const AddPreferredCueRow: React.FC<AddPreferredCueRowProps> = ({
  idPrefix,
  entries,
  busy,
  onAdd,
  ...context
}) => {
  const [cueType, setCueType] = useState('')
  const [groupId, setGroupId] = useState('')
  const [percent, setPercent] = useState(NEW_ENTRY_PERCENT)

  const cueTypes = addableCueTypes(context)
  const groups = cueType ? addableGroups(cueType, context, entries) : []
  const headroom = cueType ? headroomFor(entries, cueType) : 0
  const shownPercent = Math.min(percent, headroom)
  const canAdd = !busy && cueType !== '' && groups.some((g) => g.id === groupId) && shownPercent > 0

  const chooseCueType = (next: string) => {
    setCueType(next)
    setGroupId('')
    setPercent(NEW_ENTRY_PERCENT)
  }

  const submit = async () => {
    if (!canAdd) return
    if (await onAdd({ cueType, groupId, percent: shownPercent })) chooseCueType('')
  }

  return (
    <div className="border-t border-gray-200 dark:border-gray-600 pt-4">
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label htmlFor={`${idPrefix}-cue`} className={LABEL_CLASS}>
            Cue
          </label>
          <select
            id={`${idPrefix}-cue`}
            value={cueType}
            onChange={(e) => chooseCueType(e.target.value)}
            disabled={busy || cueTypes.length === 0}
            className={INPUT_CLASS}>
            <option value="">Choose a cue</option>
            {cueTypes.map((type) => (
              <option key={type} value={type}>
                {type}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor={`${idPrefix}-group`} className={LABEL_CLASS}>
            Group
          </label>
          <select
            id={`${idPrefix}-group`}
            value={groupId}
            onChange={(e) => setGroupId(e.target.value)}
            disabled={busy || groups.length === 0}
            className={INPUT_CLASS}>
            <option value="">Choose a group</option>
            {groups.map((group) => (
              <option key={group.id} value={group.id}>
                {group.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor={`${idPrefix}-percent`} className={LABEL_CLASS}>
            Percent
          </label>
          <div className="flex items-center gap-2">
            <DraftNumberField
              id={`${idPrefix}-percent`}
              min={1}
              max={Math.max(1, headroom)}
              step={1}
              value={shownPercent}
              onCommit={setPercent}
              disabled={busy || headroom === 0}
              className={`w-20 ${INPUT_CLASS}`}
            />
            <span className="text-sm text-gray-600 dark:text-gray-400">%</span>
          </div>
        </div>
        <button
          type="button"
          className="px-3 py-1.5 text-sm rounded-md bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed"
          onClick={() => void submit()}
          disabled={!canAdd}>
          Add
        </button>
      </div>
      {cueType && headroom === 0 ? (
        <p className="text-xs text-gray-500 dark:text-gray-400 mt-2">
          {cueType} entries already add up to 100%. Lower one to add another.
        </p>
      ) : null}
      {cueType && headroom > 0 && groups.length === 0 ? (
        <p className="text-xs text-gray-500 dark:text-gray-400 mt-2">
          Every enabled group with {cueType} is already listed.
        </p>
      ) : null}
    </div>
  )
}
