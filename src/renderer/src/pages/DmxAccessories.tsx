import { useState } from 'react'
import { useAtom, useAtomValue } from 'jotai'
import equal from 'fast-deep-equal'
import type { DmxAccessory } from '../../../photonics-dmx/types/accessories'
import { dmxRigsAtom } from '../atoms'
import { accessoriesAtom, accessoriesLoadedAtom, accessoryStatesAtom } from '../state/accessories'
import { masterOutputAtom } from '../state/masterOutput'
import { saveAccessories, testAccessory } from '../ipcApi'
import { useToast } from '../hooks/useToast'
import { useConfirm } from '../hooks/useConfirm'
import { useUnloadGuard } from '../hooks/useUnloadGuard'
import { useConsoleActive } from '../hooks/useConsoleActive'
import { useLifecyclePhase } from '../hooks/useLifecyclePhase'
import AccessoryCard from '../components/accessories/AccessoryCard'
import AccessoryEditorModal from '../components/accessories/AccessoryEditorModal'
import {
  accessoryChannelConflicts,
  worstConflictLevel,
} from '../components/accessories/accessoryChannelConflicts'
import { newAccessory } from '../components/accessories/accessoryDisplay'
import { withOutputToggled } from '../components/accessories/accessoryRouting'
import { createLogger } from '../../../shared/logger'

const log = createLogger('DmxAccessories')

interface HoldSources {
  faulted: boolean
  blackout: boolean
  consoleActive: boolean
  accessoriesOutputEnabled: boolean
}

/** Why every accessory is held off, or null while they may fire. */
function heldOffReason(sources: HoldSources): string | null {
  if (sources.faulted) return 'The lighting controllers stopped after an error'
  if (sources.blackout) return 'Blackout is on'
  if (sources.consoleActive) return 'The DMX Console holds the output'
  if (!sources.accessoriesOutputEnabled) return 'Accessories are disabled in Global Output'
  return null
}

/** The DMX Setup tab for smoke machines, sparks, flames and anything else a trigger fires. */
const DmxAccessories = () => {
  const { showToast } = useToast()
  const confirm = useConfirm()
  const [accessories, setAccessories] = useAtom(accessoriesAtom)
  const loaded = useAtomValue(accessoriesLoadedAtom)
  const states = useAtomValue(accessoryStatesAtom)
  const rigs = useAtomValue(dmxRigsAtom)
  const { accessoriesOutputEnabled, blackout } = useAtomValue(masterOutputAtom)
  const consoleActive = useConsoleActive()
  const faulted = useLifecyclePhase() === 'failed'

  const [editing, setEditing] = useState<DmxAccessory | null>(null)
  const [baseline, setBaseline] = useState<DmxAccessory | null>(null)
  const [saving, setSaving] = useState(false)
  const unsaved = !equal(editing, baseline)
  useUnloadGuard(unsaved)

  const open = (accessory: DmxAccessory): void => {
    setEditing(accessory)
    setBaseline(accessory)
  }
  const close = (): void => {
    setEditing(null)
    setBaseline(null)
  }

  const conflictsFor = (accessory: DmxAccessory) =>
    accessoryChannelConflicts(accessory, rigs, accessories)

  /** Writes the list, putting the previous one back and saying so if the write fails. */
  const persist = async (next: DmxAccessory[]): Promise<boolean> => {
    const previous = accessories
    setAccessories(next)
    setSaving(true)
    try {
      const result = await saveAccessories(next)
      if (result.success) return true
      showToast(result.error, 'error', 5000)
    } catch (error) {
      log.error('Failed to save the DMX accessories', error)
      showToast('Failed to save the DMX accessories.', 'error', 5000)
    } finally {
      setSaving(false)
    }
    setAccessories(previous)
    return false
  }

  /** Asks before an enabled accessory is saved onto a channel an active rig or accessory writes. */
  const confirmConflicts = async (saved: DmxAccessory, cancelLabel: string): Promise<boolean> => {
    if (!saved.enabled || worstConflictLevel(conflictsFor(saved)) !== 'critical') return true
    return confirm({
      title: 'Channel conflict',
      message: `${saved.name} shares a channel that is already in use. It will write over it every frame.`,
      confirmLabel: 'Save anyway',
      cancelLabel,
    })
  }

  const handleSave = async (saved: DmxAccessory): Promise<void> => {
    if (saving) return
    if (!(await confirmConflicts(saved, 'Keep editing'))) return
    const exists = accessories.some((a) => a.id === saved.id)
    const next = exists
      ? accessories.map((a) => (a.id === saved.id ? saved : a))
      : [...accessories, saved]
    if (await persist(next)) close()
  }

  const handleDelete = async (): Promise<void> => {
    if (!editing || saving) return
    const go = await confirm({
      title: 'Confirm Delete',
      message: `Delete ${editing.name}?`,
      confirmLabel: 'Delete',
      danger: true,
    })
    if (!go) return
    if (await persist(accessories.filter((a) => a.id !== editing.id))) close()
  }

  const handleCancel = async (): Promise<void> => {
    if (unsaved) {
      const discard = await confirm({
        title: 'Discard changes?',
        message: 'This accessory has unsaved changes. Closing the editor will lose them.',
        confirmLabel: 'Discard',
        danger: true,
      })
      if (!discard) return
    }
    close()
  }

  const saveFromCard = async (saved: DmxAccessory): Promise<void> => {
    if (saving) return
    if (!(await confirmConflicts(saved, 'Cancel'))) return
    await persist(accessories.map((a) => (a.id === saved.id ? saved : a)))
  }

  const handleTest = async (accessory: DmxAccessory, edge: 'down' | 'up'): Promise<void> => {
    try {
      const result = await testAccessory(accessory.id, edge)
      if (!result.success) showToast(result.error, 'error', 5000)
    } catch (error) {
      log.error('Failed to test the accessory', error)
      showToast('Failed to test the accessory.', 'error', 5000)
    }
  }

  const heldReason = heldOffReason({ faulted, blackout, consoleActive, accessoriesOutputEnabled })

  return (
    <div>
      <p className="text-sm text-gray-600 dark:text-gray-400 mb-2">
        Accessories are DMX devices that are not lights, such as smoke machines, cold spark units
        and flame units. A triggered accessory sets its channels when a trigger fires: fog from YARG
        or RB3, a strobe, a YARG cue, a keyboard key, or holding its test button. A fixed value
        accessory holds its channels at set values all the time.
      </p>
      <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
        The max duration caps every burst, however long the game asks for, so a long fog does not
        fill a small room. The Accessories switch in Global Output and blackout set every accessory
        channel to 0.
      </p>
      <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
        While intended for use with non-lighting devices, you can also use this to trigger advanced
        features on lights that are not otherwise supported. For example, if you have a spinning
        style mover, you could enable the spin when a cue like Big YARG Ending fires.
      </p>

      {heldReason !== null && (
        <div
          role="status"
          className="mb-4 p-3 rounded-sm border border-amber-400 bg-amber-50 dark:bg-amber-900/20 text-sm text-amber-800 dark:text-amber-200">
          {`${heldReason}, so every accessory is held off.`}
        </div>
      )}

      {accessories.length > 0 ? (
        <div
          className="grid gap-4 mb-6"
          style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(360px, 100%), 1fr))' }}>
          {accessories.map((accessory) => (
            <AccessoryCard
              key={accessory.id}
              accessory={accessory}
              state={states[accessory.id]}
              conflicts={conflictsFor(accessory)}
              busy={saving}
              onToggleEnabled={(enabled) => void saveFromCard({ ...accessory, enabled })}
              onToggleOutput={(id) => void saveFromCard(withOutputToggled(accessory, id))}
              onTest={(edge) => void handleTest(accessory, edge)}
              onEdit={() => open(accessory)}
            />
          ))}
        </div>
      ) : (
        loaded && <p className="text-sm text-gray-500 mb-4">No accessories configured</p>
      )}

      <button
        type="button"
        onClick={() => open(newAccessory(rigs, accessories))}
        className="px-4 py-2 bg-blue-500 text-white rounded-sm hover:bg-blue-600">
        + Accessory
      </button>

      {editing && (
        <AccessoryEditorModal
          accessory={editing}
          onChange={setEditing}
          conflicts={conflictsFor(editing)}
          onSave={(saved) => void handleSave(saved)}
          onCancel={() => void handleCancel()}
          onDelete={
            accessories.some((a) => a.id === editing.id) ? () => void handleDelete() : undefined
          }
          saving={saving}
        />
      )}
    </div>
  )
}

export default DmxAccessories
