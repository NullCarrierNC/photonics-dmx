import React, { useId } from 'react'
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
  /** Read a rig file and open the import dialog. */
  onImport: () => void
  /** Write the selected rig to a file. */
  onExport: () => void
  /** Greys New Rig, Duplicate, Delete and Import Rig while rig writes are held. */
  writesHeld: boolean
  /** The open rig's read has answered, so its name can be edited. */
  rigLoaded: boolean
}

const fileButton =
  'px-4 py-2 bg-blue-500 text-white rounded-sm hover:bg-blue-600 text-sm disabled:opacity-50 disabled:cursor-not-allowed'

interface ImportRigButtonProps {
  onImport: () => void
  writesHeld: boolean
}

/** Shared by the rig section and the page's no-templates state, since a rig file brings its templates. */
export const ImportRigButton: React.FC<ImportRigButtonProps> = ({ onImport, writesHeld }) => (
  <button
    type="button"
    onClick={onImport}
    disabled={writesHeld}
    title="Import a rig from a file"
    className={fileButton}>
    Import Rig
  </button>
)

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
  onImport,
  onExport,
  writesHeld,
  rigLoaded,
}) => {
  const selectRig = async (nextId: string): Promise<void> => {
    if (!(await onBeforeDiscardingUnsaved())) return
    setActiveRigId(nextId)
  }
  const rigSelectId = useId()
  const rigNameId = useId()

  return (
    <div className="@container mb-6 p-4 bg-gray-50 dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3">
        <div className="row-start-1 col-start-1 col-span-2 @min-[49rem]:col-span-1 flex flex-wrap items-center gap-3 min-w-0">
          <div className="flex items-center gap-2 min-w-0 max-w-full">
            <label
              htmlFor={rigSelectId}
              className="w-12 shrink-0 text-sm font-medium text-gray-700 dark:text-gray-300">
              Rig:
            </label>
            <select
              id={rigSelectId}
              value={activeRigId || ''}
              onChange={(e) => void selectRig(e.target.value)}
              className="w-56 min-w-0 border border-gray-300 dark:border-gray-600 rounded-sm px-3 py-2 bg-white dark:bg-gray-700 text-gray-900 dark:text-white">
              {rigs.map((rig) => (
                <option key={rig.id} value={rig.id}>
                  {rig.name}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap gap-2">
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
          </div>
        </div>

        <div className="row-start-3 col-start-1 col-span-2 justify-self-end @min-[49rem]:row-start-1 @min-[49rem]:col-start-2 @min-[49rem]:col-span-1 flex gap-2">
          <ImportRigButton onImport={onImport} writesHeld={writesHeld} />
          <button
            type="button"
            onClick={onExport}
            disabled={!activeRigId}
            title="Export the selected rig to a file"
            className={fileButton}>
            Export Rig
          </button>
        </div>

        <div className="row-start-2 col-start-1 col-span-2 flex items-center gap-2 min-w-0">
          <label
            htmlFor={rigNameId}
            className="w-12 shrink-0 text-sm font-medium text-gray-700 dark:text-gray-300">
            Name:
          </label>
          <input
            id={rigNameId}
            type="text"
            value={rigName}
            onChange={(e) => setRigName(e.target.value)}
            disabled={!rigLoaded}
            className="w-56 min-w-0 border border-gray-300 dark:border-gray-600 rounded-sm px-2 py-1 text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-white disabled:opacity-50 disabled:cursor-not-allowed"
            placeholder="Rig Name"
          />
        </div>
      </div>
    </div>
  )
}

export default LightsLayoutRigSection
