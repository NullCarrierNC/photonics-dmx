import React, { useId } from 'react'
import Modal from '../../../Modal'
import type {
  VariableDefinition,
  VariableScope,
  VariableType,
  NodeCueKind,
  NodeCueMode,
} from '../../../../../../photonics-dmx/cues/types/nodeCueTypes'
import {
  VARIABLE_SCOPES,
  VARIABLE_TYPES,
} from '../../../../../../photonics-dmx/cues/types/nodeCueTypes'
import { COLOR_OPTIONS, isColor } from '../../../../../../photonics-dmx/types'
import {
  initialValueIssue,
  variableNameIssue,
} from '../../../../../../photonics-dmx/cues/node/cueValueRules'
import ColorListEditor from '../shared/ColorListEditor'
import FieldIssue, { issueAttributes } from '../shared/FieldIssue'
import { DraftNumberField } from '../../../controls/DraftField'
import {
  AUDIO_EVENT_OPTIONS,
  YARG_EVENT_OPTIONS_CATEGORIZED,
  RB3_EVENT_OPTIONS_CATEGORIZED,
  getDefaultEventOption,
} from '../../lib/options'

type VariableFormDialogProps = {
  isOpen: boolean
  title: string
  formData: Partial<VariableDefinition>
  onFormDataChange: (data: Partial<VariableDefinition>) => void
  onSave: () => void
  onCancel: () => void
  activeMode: NodeCueMode
  cueKind: NodeCueKind
  isEffectMode: boolean
  /** Offers the scope choice, for a variable a cue declares. */
  showScope?: boolean
  editingVar: VariableDefinition | null
}

/** Which cues share the variable's value under each scope. */
const SCOPE_LABELS: Record<VariableScope, string> = {
  'cue': 'This cue',
  'cue-group': 'Cues in this group',
  'cross-group': 'Cues in every group',
}

function getInitialValueInput(
  type: VariableType,
  value: VariableDefinition['initialValue'] | undefined,
  onChange: (val: VariableDefinition['initialValue']) => void,
  activeMode: NodeCueMode,
  cueKind: NodeCueKind,
  issueProps: ReturnType<typeof issueAttributes>,
) {
  const defaultEventValue = getDefaultEventOption(activeMode, cueKind)?.value ?? ''
  // Categorized event set per mode (RB3 and YARG are both categorized; audio is a flat list).
  const categorizedEvents =
    activeMode === 'rb3' ? RB3_EVENT_OPTIONS_CATEGORIZED : YARG_EVENT_OPTIONS_CATEGORIZED
  const eventOptionValues =
    activeMode === 'audio'
      ? AUDIO_EVENT_OPTIONS.map((option) => option.value)
      : categorizedEvents.flatMap((category) => category.events.map((event) => event.value))
  const selectedEventValue =
    typeof value === 'string' && eventOptionValues.includes(value) ? value : defaultEventValue

  switch (type) {
    case 'boolean':
      return (
        <select
          className="rounded-sm border px-2 py-1 bg-gray-50 dark:bg-gray-800 dark:border-gray-700"
          value={value === true ? 'true' : 'false'}
          onChange={(e) => onChange(e.target.value === 'true')}>
          <option value="true">true</option>
          <option value="false">false</option>
        </select>
      )
    case 'string':
    case 'cue-type':
      return (
        <input
          type="text"
          className="rounded-sm border px-2 py-1 bg-gray-50 dark:bg-gray-800 dark:border-gray-700"
          value={(value as string) ?? ''}
          onChange={(e) => onChange(e.target.value)}
        />
      )
    case 'color':
      return (
        <select
          className="rounded-sm border px-2 py-1 bg-gray-50 dark:bg-gray-800 dark:border-gray-700"
          value={(value as string) ?? 'blue'}
          onChange={(e) => onChange(e.target.value)}
          {...issueProps}>
          {typeof value === 'string' && !isColor(value) && (
            <option value={value} disabled>
              {value}
            </option>
          )}
          {COLOR_OPTIONS.map((color) => (
            <option key={color} value={color}>
              {color}
            </option>
          ))}
        </select>
      )
    case 'event':
      return (
        <select
          className="rounded-sm border px-2 py-1 bg-gray-50 dark:bg-gray-800 dark:border-gray-700"
          value={selectedEventValue}
          onChange={(e) => onChange(e.target.value)}>
          {activeMode === 'audio'
            ? AUDIO_EVENT_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))
            : categorizedEvents.map((category) => (
                <optgroup key={category.category} label={category.category}>
                  {category.events.map((event) => (
                    <option key={event.value} value={event.value}>
                      {event.label}
                    </option>
                  ))}
                </optgroup>
              ))}
        </select>
      )
    case 'light-array':
      return (
        <div className="text-xs text-gray-500 italic py-1">
          Empty array (populated via config-data node)
        </div>
      )
    case 'color-array':
      return (
        <ColorListEditor
          colors={Array.isArray(value) ? value : []}
          onColorsChange={(colors) => onChange(colors)}
        />
      )
    case 'number':
    default:
      return (
        <DraftNumberField
          step={0.1}
          // A cue variable holds whatever the author needs, so keep the precision they type.
          decimals={6}
          className="rounded-sm border px-2 py-1 bg-gray-50 dark:bg-gray-800 dark:border-gray-700"
          value={(value as number) ?? 0}
          onCommit={onChange}
        />
      )
  }
}

const VariableFormDialog: React.FC<VariableFormDialogProps> = ({
  isOpen,
  title,
  formData,
  onFormDataChange,
  onSave,
  onCancel,
  activeMode,
  cueKind,
  isEffectMode,
  showScope = false,
  editingVar,
}) => {
  const titleId = useId()
  const issueId = useId()
  const nameIssueId = useId()
  if (!isOpen) return null

  const typedNameIssue = formData.name ? variableNameIssue(formData.name) : null

  const initialIssue =
    formData.type && formData.initialValue !== undefined
      ? initialValueIssue(formData.type, formData.initialValue)
      : null

  const handleTypeChange = (newType: VariableType) => {
    let newValue: VariableDefinition['initialValue'] = 0
    if (newType === 'boolean') newValue = false
    else if (newType === 'string' || newType === 'cue-type') newValue = ''
    else if (newType === 'event') newValue = getDefaultEventOption(activeMode, cueKind)?.value ?? ''
    else if (newType === 'color') newValue = 'blue'
    else if (newType === 'light-array' || newType === 'color-array') newValue = []
    onFormDataChange({ ...formData, type: newType, initialValue: newValue })
  }

  return (
    <Modal
      onClose={onCancel}
      labelledBy={titleId}
      dismissible={false}
      panelClassName="bg-white dark:bg-gray-800 rounded-lg shadow-xl p-6 w-96 max-w-full">
      <h3 id={titleId} className="font-semibold text-lg mb-4">
        {title}
      </h3>
      <div className="space-y-3">
        <label className="flex flex-col font-medium text-sm">
          Name
          <input
            type="text"
            className="mt-1 rounded-sm border px-2 py-1 bg-gray-50 dark:bg-gray-800 dark:border-gray-700"
            value={formData.name ?? ''}
            onChange={(e) => onFormDataChange({ ...formData, name: e.target.value })}
            placeholder="variableName"
            disabled={!!editingVar}
            {...issueAttributes(typedNameIssue, nameIssueId)}
          />
          <FieldIssue issue={typedNameIssue} id={nameIssueId} />
          <span className="text-[10px] text-gray-500 mt-1">
            Must start with letter or underscore
          </span>
        </label>

        <label className="flex flex-col font-medium text-sm">
          Type
          <select
            className="mt-1 rounded-sm border px-2 py-1 bg-gray-50 dark:bg-gray-800 dark:border-gray-700"
            value={formData.type ?? 'number'}
            onChange={(e) => handleTypeChange(e.target.value as VariableType)}>
            {VARIABLE_TYPES.map((t) => (
              <option key={t} value={t}>
                {t.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())}
              </option>
            ))}
          </select>
        </label>

        {showScope && (
          <label className="flex flex-col font-medium text-sm">
            Shared by
            <select
              className="mt-1 rounded-sm border px-2 py-1 bg-gray-50 dark:bg-gray-800 dark:border-gray-700"
              value={formData.scope ?? 'cue'}
              onChange={(e) =>
                onFormDataChange({ ...formData, scope: e.target.value as VariableScope })
              }>
              {VARIABLE_SCOPES.map((scope) => (
                <option key={scope} value={scope}>
                  {SCOPE_LABELS[scope]}
                </option>
              ))}
            </select>
          </label>
        )}

        <label className="flex flex-col font-medium text-sm">
          Initial Value
          {getInitialValueInput(
            (formData.type as VariableType) ?? 'number',
            formData.initialValue,
            (val) => onFormDataChange({ ...formData, initialValue: val }),
            activeMode,
            cueKind,
            issueAttributes(initialIssue, issueId),
          )}
          <FieldIssue issue={initialIssue} id={issueId} />
        </label>

        <label className="flex flex-col font-medium text-sm">
          Description (optional)
          <input
            type="text"
            className="mt-1 rounded-sm border px-2 py-1 bg-gray-50 dark:bg-gray-800 dark:border-gray-700"
            value={formData.description ?? ''}
            onChange={(e) => onFormDataChange({ ...formData, description: e.target.value })}
            placeholder="What this variable is for"
          />
        </label>

        {isEffectMode && (
          <label className="flex items-center gap-2 font-medium text-sm">
            <input
              type="checkbox"
              checked={formData.isParameter ?? false}
              onChange={(e) => onFormDataChange({ ...formData, isParameter: e.target.checked })}
              className="rounded-sm"
            />
            <span>Is Parameter</span>
            <span className="text-[10px] text-gray-500 font-normal">(Expose as effect input)</span>
          </label>
        )}
      </div>

      <div className="flex gap-2 mt-6">
        <button
          className="flex-1 px-3 py-2 rounded-sm bg-blue-600 text-white hover:bg-blue-500"
          onClick={onSave}>
          Save
        </button>
        <button
          className="px-3 py-2 rounded-sm bg-gray-200 dark:bg-gray-700 hover:bg-gray-300 dark:hover:bg-gray-600"
          onClick={onCancel}>
          Cancel
        </button>
      </div>
    </Modal>
  )
}

export default VariableFormDialog
