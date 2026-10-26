import React from 'react'
import { FiTrash2 } from 'react-icons/fi'
import type { AccessoryTrigger } from '../../../../photonics-dmx/types/accessories'
import type { CueType } from '../../../../photonics-dmx/cues/types/cueTypes'
import { FIELD_CLASS } from '../controls/fieldClasses'
import { ACCESSORY_CUE_TYPE_OPTIONS, cueTypeLabel, triggerLabel } from './accessoryDisplay'
import { AccessoryKeyTrigger } from './AccessoryKeyTrigger'

const NEW_KEY = { code: 'F9', ctrl: false, alt: false, shift: false, meta: false }

type AddableType = 'fog' | 'strobe' | 'bonus-effect' | 'star-power' | 'cue-types' | 'key'

const ADDABLE: ReadonlyArray<{ type: AddableType; label: string; help: string }> = [
  {
    type: 'fog',
    label: 'Fog',
    help: 'YARG and RB3. On while the game runs fog, up to the max duration.',
  },
  {
    type: 'strobe',
    label: 'Strobe',
    help: 'On while any strobe runs, up to the max duration. It does not flash with the strobe.',
  },
  {
    type: 'bonus-effect',
    label: 'Bonus effect',
    help: 'YARG only. On for 4 beats when YARG calls its bonus effect, up to the max duration.',
  },
  {
    type: 'star-power',
    label: 'Star power',
    help: "YARG only. On while any player's star power is active, up to the max duration.",
  },
  {
    type: 'cue-types',
    label: 'Lighting cues',
    help: 'YARG only. On while one of the chosen cues plays, up to the max duration.',
  },
  {
    type: 'key',
    label: 'Key',
    help: 'A key press fires it.',
  },
]

function triggerHelp(trigger: AccessoryTrigger): string {
  if (trigger.type === 'key') {
    return trigger.mode === 'while-held'
      ? 'On while the key is held, up to the max duration.'
      : 'Fires for the max duration on each press.'
  }
  return ADDABLE.find((entry) => entry.type === trigger.type)?.help ?? ''
}

interface AccessoryTriggerListProps {
  triggers: readonly AccessoryTrigger[]
  onChange: (triggers: AccessoryTrigger[]) => void
}

/** The triggers that fire an accessory, with a picker to add one. */
export function AccessoryTriggerList({
  triggers,
  onChange,
}: AccessoryTriggerListProps): React.JSX.Element {
  const has = (type: AccessoryTrigger['type']): boolean => triggers.some((t) => t.type === type)
  const add = (type: AddableType): void => {
    onChange([
      ...triggers,
      type === 'cue-types'
        ? { type, cueTypes: [] }
        : type === 'key'
          ? { type, binding: NEW_KEY, mode: 'one-shot', scope: 'focused' }
          : { type },
    ])
  }
  const replace = (index: number, trigger: AccessoryTrigger): void =>
    onChange(triggers.map((t, i) => (i === index ? trigger : t)))
  const toggleCue = (index: number, cueTypes: CueType[], cueType: CueType): void => {
    const next = cueTypes.includes(cueType)
      ? cueTypes.filter((c) => c !== cueType)
      : [...cueTypes, cueType]
    replace(index, { type: 'cue-types', cueTypes: next })
  }

  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-semibold text-gray-800 dark:text-gray-200">Triggers</legend>
      <ul className="space-y-2">
        {triggers.map((trigger, index) => (
          <li
            key={index}
            className="rounded-sm border border-gray-200 dark:border-gray-600 p-2 text-sm">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="font-medium">
                  {trigger.type === 'cue-types' ? 'Lighting cues' : triggerLabel(trigger)}
                </div>
                <div className="text-xs text-gray-500 dark:text-gray-400">
                  {triggerHelp(trigger)}
                </div>
              </div>
              <button
                type="button"
                onClick={() => onChange(triggers.filter((_, i) => i !== index))}
                aria-label={`Remove trigger ${triggerLabel(trigger)}`}
                className="p-1 text-gray-500 hover:text-red-600">
                <FiTrash2 />
              </button>
            </div>
            {trigger.type === 'key' && (
              <AccessoryKeyTrigger trigger={trigger} onChange={(next) => replace(index, next)} />
            )}
            {trigger.type === 'cue-types' && (
              <div className="mt-2 grid grid-cols-2 sm:grid-cols-3 gap-x-3 gap-y-1">
                {ACCESSORY_CUE_TYPE_OPTIONS.map((cueType) => (
                  <label key={cueType} className="flex items-center gap-1 text-xs">
                    <input
                      type="checkbox"
                      checked={trigger.cueTypes.includes(cueType)}
                      onChange={() => toggleCue(index, trigger.cueTypes, cueType)}
                    />
                    {cueTypeLabel(cueType)}
                  </label>
                ))}
              </div>
            )}
          </li>
        ))}
      </ul>
      <select
        aria-label="Add a trigger"
        value=""
        onChange={(event) => {
          const picked = ADDABLE.find((entry) => entry.type === event.target.value)
          if (picked) add(picked.type)
        }}
        className={FIELD_CLASS}>
        <option value="">Add a trigger...</option>
        {ADDABLE.map((entry) => (
          <option
            key={entry.type}
            value={entry.type}
            disabled={entry.type !== 'key' && has(entry.type)}>
            {entry.label}
          </option>
        ))}
      </select>
    </fieldset>
  )
}
