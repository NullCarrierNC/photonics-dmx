import React from 'react'
import type { DmxRig } from '../../../../photonics-dmx/types'

interface LightsLayoutRigSectionProps {
  rigs: DmxRig[]
  activeRigId: string | null
  setActiveRigId: (id: string) => void
  rigName: string
  setRigName: (name: string) => void
  /** Return false to cancel a rig change when there are unsaved edits. */
  onBeforeDiscardingUnsaved: () => Promise<boolean>
  /** Create and select an empty rig (handles its own unsaved-changes guard). */
  onNewRig: () => void
  /** Clone the selected rig (handles its own unsaved-changes guard). */
  onDuplicate: () => void
  /** Delete the selected rig (shows its own confirmation). */
  onDelete: () => void
  /** Greys New Rig, Duplicate and Delete while rig writes are held. */
  writesHeld: boolean
  /** The open rig's read has answered, so its name can be edited. */
  rigLoaded: boolean
}

const LightsLayoutRigSection: React.FC<LightsLayoutRigSectionProps> = ({
  rigs,
  activeRigId,
  setActiveRigId,
  rigName,
  setRigName,
  onBeforeDiscardingUnsaved,
  onNewRig,
  onDuplicate,
  onDelete,
  writesHeld,
  rigLoaded,
}) => {
  const selectRig = async (nextId: string): Promise<void> => {
    if (!(await onBeforeDiscardingUnsaved())) return
    setActiveRigId(nextId)
  }

  return (
    <div className="mb-6 p-4 bg-gray-50 dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700">
      <div className="flex items-center gap-4 flex-wrap">
        <div className="flex items-center gap-2">
          <label className="text-sm font-medium text-gray-700 dark:text-gray-300">Rig:</label>
          <select
            value={activeRigId || ''}
            onChange={(e) => void selectRig(e.target.value)}
            className="border border-gray-300 dark:border-gray-600 rounded-sm px-3 py-2 bg-white dark:bg-gray-700 text-gray-900 dark:text-white min-w-[200px]">
            {rigs.map((rig) => (
              <option key={rig.id} value={rig.id}>
                {rig.name}
              </option>
            ))}
          </select>
        </div>

        <button
          onClick={onNewRig}
          disabled={writesHeld}
          className="px-4 py-2 bg-green-500 text-white rounded-sm hover:bg-green-600 text-sm disabled:opacity-50 disabled:cursor-not-allowed">
          New Rig
        </button>

        <button
          onClick={onDuplicate}
          disabled={!activeRigId || writesHeld}
          title="Create a copy of the selected rig"
          className="px-4 py-2 bg-indigo-500 text-white rounded-sm hover:bg-indigo-600 text-sm disabled:opacity-50 disabled:cursor-not-allowed">
          Duplicate
        </button>

        <button
          onClick={onDelete}
          disabled={rigs.length <= 1 || writesHeld}
          title={rigs.length <= 1 ? 'You need at least one rig' : 'Delete the selected rig'}
          className="px-4 py-2 bg-red-600 text-white rounded-sm hover:bg-red-700 text-sm disabled:opacity-50 disabled:cursor-not-allowed">
          Delete
        </button>

        <div className="flex items-center gap-2">
          <label className="text-sm font-medium text-gray-700 dark:text-gray-300">Name:</label>
          <input
            type="text"
            value={rigName}
            onChange={(e) => setRigName(e.target.value)}
            disabled={!rigLoaded}
            className="border border-gray-300 dark:border-gray-600 rounded-sm px-3 py-2 bg-white dark:bg-gray-700 text-gray-900 dark:text-white min-w-[150px] disabled:opacity-50 disabled:cursor-not-allowed"
            placeholder="Rig Name"
          />
        </div>
      </div>
    </div>
  )
}

export default LightsLayoutRigSection
