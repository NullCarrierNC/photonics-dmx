import React from 'react'
import Modal from './Modal'
import LightSettings from './LightSettings'
import type { DmxFixture } from '../../../photonics-dmx/types'

interface LightSettingsModalProps {
  isOpen: boolean
  /** The working copy being edited. Edits are reported through {@link onChange}. */
  light: DmxFixture | null
  onChange: (light: DmxFixture | null) => void
  onSave: () => void
  /** Holds Save and Delete while a library write is in flight. */
  saving?: boolean
  /** Backdrop click, Escape and the Cancel button all route here. */
  onCancel: () => void
  /** Omitted for a light that has not been saved yet, which has nothing to delete. */
  onDelete?: () => void
}

/**
 * Modal wrapper around {@link LightSettings}.
 *
 * Purely presentational: dismissal from any source reports `onCancel` and the page decides whether
 * that needs confirming, so the discard rules live next to the state that knows if anything changed.
 */
const LightSettingsModal: React.FC<LightSettingsModalProps> = ({
  isOpen,
  light,
  onChange,
  onSave,
  saving = false,
  onCancel,
  onDelete,
}) => {
  if (!isOpen || !light) return null

  return (
    <Modal
      onClose={onCancel}
      labelledBy="light-settings-title"
      backdropClassName="p-4"
      // Tall form (type, name, base channels, added channels, strobe values, moving-head config),
      // so it scrolls inside the viewport rather than running off the bottom of it.
      panelClassName="bg-white dark:bg-gray-800 rounded-lg shadow-xl max-w-2xl w-full max-h-[90vh] overflow-y-auto p-6">
      <h2
        id="light-settings-title"
        className="text-xl font-bold mb-4 text-gray-900 dark:text-gray-100">
        {onDelete ? `Edit ${light.name}` : 'Add Light'}
      </h2>

      <LightSettings currentLight={light} setCurrentLight={onChange} />

      <div className="flex flex-wrap gap-2 justify-between items-center mt-6 pt-3 border-t border-gray-200 dark:border-gray-600">
        <div className="flex gap-2">
          <button
            type="button"
            onClick={onSave}
            disabled={saving}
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

export default LightSettingsModal
