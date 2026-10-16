import React, { useMemo, useState } from 'react'
import { useAtomValue } from 'jotai'
import Modal from '../Modal'
import { FIELD_CLASS } from '../controls/fieldClasses'
import { WIRE_SENDER_LABELS } from '../ActiveRigsSettings'
import { lightingPrefsAtom } from '../../atoms'
import {
  ACCESSORY_COOLDOWN_MS_MAX,
  ACCESSORY_MAX_DURATION_MS_MAX,
  ACCESSORY_MAX_DURATION_MS_MIN,
  type DmxAccessory,
  type TriggeredAccessory,
} from '../../../../photonics-dmx/types/accessories'
import { WIRE_SENDER_IDS, type WireSenderId } from '../../../../photonics-dmx/types'
import { parseDmxAccessory } from '../../../../photonics-dmx/helpers/accessoryParsing'
import { switchAccessoryType } from './accessoryDisplay'
import { AccessoryChannelRows } from './AccessoryChannelRows'
import { AccessoryTriggerList } from './AccessoryTriggerList'
import { AccessoryConflictList } from './AccessoryConflictList'
import type { AccessoryConflict } from './accessoryChannelConflicts'
import { blackoutShortcutOf } from '../../../../shared/blackoutShortcut'

interface AccessoryEditorModalProps {
  accessory: DmxAccessory
  onChange: (accessory: DmxAccessory) => void
  conflicts: readonly AccessoryConflict[]
  /** Called with the accessory as it saves, which drops a routing the editor does not show. */
  onSave: (accessory: DmxAccessory) => void
  onCancel: () => void
  /** Omitted for an accessory that has not been saved yet. */
  onDelete?: () => void
  saving: boolean
}

/** The wire outputs switched on in Settings. */
function useEnabledWireOutputs(): WireSenderId[] {
  const config = useAtomValue(lightingPrefsAtom).dmxOutputConfig
  const enabled: Record<WireSenderId, boolean> = {
    sacn: config?.sacnEnabled ?? true,
    artnet: config?.artNetEnabled ?? false,
    enttecpro: config?.enttecProEnabled ?? false,
    opendmx: config?.openDmxEnabled ?? false,
  }
  return WIRE_SENDER_IDS.filter((id) => enabled[id])
}

const millis = (raw: string): number => (raw === '' ? Number.NaN : Math.round(Number(raw) * 1000))

/** A duration out of range, said in the seconds the fields use, or null. */
function durationProblem(accessory: DmxAccessory): string | null {
  if (accessory.type !== 'triggered') return null
  const { maxDurationMs, cooldownMs } = accessory
  if (
    !Number.isFinite(maxDurationMs) ||
    maxDurationMs < ACCESSORY_MAX_DURATION_MS_MIN ||
    maxDurationMs > ACCESSORY_MAX_DURATION_MS_MAX
  ) {
    return `Max duration must be ${ACCESSORY_MAX_DURATION_MS_MIN / 1000} to ${ACCESSORY_MAX_DURATION_MS_MAX / 1000} seconds.`
  }
  if (!Number.isFinite(cooldownMs) || cooldownMs < 0 || cooldownMs > ACCESSORY_COOLDOWN_MS_MAX) {
    return `Cooldown must be 0 to ${ACCESSORY_COOLDOWN_MS_MAX / 1000} seconds.`
  }
  return null
}

const SECTION_TITLE = 'text-sm font-semibold text-gray-800 dark:text-gray-200'

/** The triggers, durations and output channels of a triggered accessory. */
function TriggeredFields({
  accessory,
  onChange,
}: {
  accessory: TriggeredAccessory
  onChange: (accessory: TriggeredAccessory) => void
}): React.JSX.Element {
  return (
    <>
      <AccessoryTriggerList
        triggers={accessory.triggers}
        onChange={(triggers) => onChange({ ...accessory, triggers })}
      />

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="flex flex-col gap-1 text-sm">
          <label htmlFor="accessory-max-duration">Max duration (seconds)</label>
          <input
            id="accessory-max-duration"
            aria-describedby="accessory-max-duration-help"
            type="number"
            min={0.1}
            max={60}
            step={0.1}
            value={Number.isFinite(accessory.maxDurationMs) ? accessory.maxDurationMs / 1000 : ''}
            onChange={(event) =>
              onChange({ ...accessory, maxDurationMs: millis(event.target.value) })
            }
            className={FIELD_CLASS}
          />
          <span
            id="accessory-max-duration-help"
            className="text-xs text-gray-500 dark:text-gray-400">
            The longest a single burst runs, however long the game asks for.
          </span>
        </div>
        <div className="flex flex-col gap-1 text-sm">
          <label htmlFor="accessory-cooldown">Cooldown (seconds)</label>
          <input
            id="accessory-cooldown"
            aria-describedby="accessory-cooldown-help"
            type="number"
            min={0}
            max={300}
            step={0.1}
            value={Number.isFinite(accessory.cooldownMs) ? accessory.cooldownMs / 1000 : ''}
            onChange={(event) => onChange({ ...accessory, cooldownMs: millis(event.target.value) })}
            className={FIELD_CLASS}
          />
          <span id="accessory-cooldown-help" className="text-xs text-gray-500 dark:text-gray-400">
            After a burst, no trigger fires it again until this has passed.
          </span>
        </div>
      </div>

      <AccessoryChannelRows
        title="DMX Output Channels"
        help="Each channel takes its on value while the accessory fires and its off value otherwise. Blackout and the Accessories switch in Global Output set it to 0."
        rows={accessory.channels}
        columns={[
          { key: 'channel', label: 'Channel', max: 512 },
          { key: 'onValue', label: 'On value', max: 255 },
          { key: 'offValue', label: 'Off value', max: 255 },
        ]}
        onChange={(channels) => onChange({ ...accessory, channels })}
        newRow={() => ({ channel: Number.NaN, onValue: 255, offValue: 0 })}
        addLabel="+ Channel"
        allowEmpty={false}
      />
    </>
  )
}

/** Edits one accessory. Purely presentational, the page owns the working copy and the save. */
const AccessoryEditorModal: React.FC<AccessoryEditorModalProps> = ({
  accessory,
  onChange,
  conflicts,
  onSave,
  onCancel,
  onDelete,
  saving,
}) => {
  const outputs = useEnabledWireOutputs()
  const prefs = useAtomValue(lightingPrefsAtom)
  // The accessory as it was before the last Type switch, so switching back restores it.
  const [otherType, setOtherType] = useState<DmxAccessory | null>(null)
  const routed = (id: WireSenderId): boolean =>
    accessory.outputs === undefined || accessory.outputs.includes(id)
  // The DMX Adapters field shows only with two or more adapters enabled. While it is hidden the
  // accessory saves with no routing, so it publishes to every enabled adapter.
  const routingShown = outputs.length > 1
  const routedNowhere = routingShown && !outputs.some(routed)
  const missed = routingShown ? [] : outputs.filter((id) => !routed(id))
  const problem = useMemo(() => {
    const parsed = parseDmxAccessory(accessory, 'Accessory', blackoutShortcutOf(prefs))
    return parsed.ok ? null : durationProblem(accessory) ?? parsed.error
  }, [accessory, prefs])
  const save = (): void => {
    const { outputs: _hidden, ...unrouted } = accessory
    onSave(routingShown ? accessory : unrouted)
  }

  const toggleOutput = (id: WireSenderId): void => {
    const current = accessory.outputs ?? [...WIRE_SENDER_IDS]
    const next = current.includes(id) ? current.filter((o) => o !== id) : [...current, id]
    const all = WIRE_SENDER_IDS.every((o) => next.includes(o))
    const { outputs: _dropped, ...rest } = accessory
    onChange(all ? rest : { ...rest, outputs: next })
  }

  return (
    <Modal
      onClose={onCancel}
      labelledBy="accessory-editor-title"
      backdropClassName="p-4"
      panelClassName="bg-white dark:bg-gray-800 rounded-lg shadow-xl max-w-2xl w-full max-h-[90vh] overflow-y-auto p-6 space-y-5 text-gray-900 dark:text-gray-100">
      <h2 id="accessory-editor-title" className="text-xl font-bold">
        {onDelete ? `Edit ${accessory.name}` : 'Add Accessory'}
      </h2>

      <div className="flex items-end gap-4">
        <label className="flex flex-col gap-1 text-sm grow">
          Name
          <input
            type="text"
            value={accessory.name}
            onChange={(event) => onChange({ ...accessory, name: event.target.value })}
            className={FIELD_CLASS}
          />
        </label>
        <label className="flex items-center gap-2 text-sm pb-2">
          <input
            type="checkbox"
            checked={accessory.enabled}
            onChange={(event) => onChange({ ...accessory, enabled: event.target.checked })}
          />
          Enabled
        </label>
      </div>

      <div className="flex flex-col gap-1 text-sm">
        <label htmlFor="accessory-type">Type</label>
        <select
          id="accessory-type"
          aria-describedby="accessory-type-help"
          value={accessory.type}
          onChange={(event) => {
            if (event.target.value === accessory.type) return
            onChange(switchAccessoryType(accessory, otherType))
            setOtherType(accessory)
          }}
          className={FIELD_CLASS}>
          <option value="triggered">Triggered</option>
          <option value="fixed">Fixed value</option>
        </select>
        <span id="accessory-type-help" className="text-xs text-gray-500 dark:text-gray-400">
          {accessory.type === 'triggered'
            ? 'Fires its channels when a trigger does, for at most the max duration.'
            : 'Holds its channels at fixed values whenever output runs, such as a hazer level or a fan.'}
        </span>
      </div>

      {accessory.type === 'triggered' ? (
        <TriggeredFields accessory={accessory} onChange={onChange} />
      ) : (
        <AccessoryChannelRows
          title="DMX Output Channels"
          help="Each channel holds its value whenever output runs."
          rows={accessory.channels}
          columns={[
            { key: 'channel', label: 'Channel', max: 512 },
            { key: 'value', label: 'Value', max: 255 },
          ]}
          onChange={(channels) => onChange({ ...accessory, channels })}
          newRow={() => ({ channel: Number.NaN, value: 0 })}
          addLabel="+ Channel"
          allowEmpty={false}
        />
      )}

      {missed.length > 0 && (
        <p role="note" className="text-xs text-amber-700 dark:text-amber-400">
          {`Not routed to ${missed.map((id) => WIRE_SENDER_LABELS[id]).join(', ')}. `}
          Saving routes it to every enabled DMX adapter.
        </p>
      )}
      {routingShown && (
        <fieldset className="space-y-1">
          <legend className={SECTION_TITLE}>DMX Adapters</legend>
          <div className="flex flex-wrap gap-4 text-sm">
            {WIRE_SENDER_IDS.filter((id) => outputs.includes(id)).map((id) => (
              <label key={id} className="flex items-center gap-1">
                <input type="checkbox" checked={routed(id)} onChange={() => toggleOutput(id)} />
                {WIRE_SENDER_LABELS[id]}
              </label>
            ))}
          </div>
        </fieldset>
      )}

      <AccessoryConflictList conflicts={conflicts} />
      {(routedNowhere || problem) && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {routedNowhere
            ? 'Tick at least one DMX adapter, or the accessory reaches no wire.'
            : problem}
        </p>
      )}

      <div className="flex flex-wrap gap-2 justify-between items-center pt-3 border-t border-gray-200 dark:border-gray-600">
        <div className="flex gap-2">
          <button
            type="button"
            onClick={save}
            disabled={saving || problem !== null || routedNowhere}
            className="px-4 py-2 bg-green-500 text-white rounded-sm hover:bg-green-600 disabled:opacity-50 text-sm">
            Save
          </button>
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-2 bg-gray-400 text-white rounded-sm hover:bg-gray-500 text-sm">
            Cancel
          </button>
        </div>
        {onDelete && (
          <button
            type="button"
            onClick={onDelete}
            disabled={saving}
            className="px-4 py-2 bg-red-500 text-white rounded-sm hover:bg-red-600 disabled:opacity-50 text-sm">
            Delete
          </button>
        )}
      </div>
    </Modal>
  )
}

export default AccessoryEditorModal
