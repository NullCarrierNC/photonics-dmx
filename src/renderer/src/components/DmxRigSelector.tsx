import React from 'react'
import { DmxRigSelectField } from './DmxRigSelectField'
import type { PreviewRigPicker } from '../hooks/usePreviewRigPicker'

/**
 * Component for selecting a DMX rig to preview, or the active rig when only one may be active.
 */
const DmxRigSelector: React.FC<PreviewRigPicker> = ({
  rigs,
  selectedRigId,
  onRigChange,
  switchesActiveRig,
  busy,
  error,
}) => {
  if (rigs.length === 0) {
    return (
      <div className="mb-6">
        <p className="text-sm text-gray-600 dark:text-gray-400">
          {switchesActiveRig
            ? 'No rigs configured. Create a rig in Lights Layout to see DMX preview.'
            : 'No active rigs configured. Create and activate a rig in Lights Layout to see DMX preview.'}
        </p>
      </div>
    )
  }

  return (
    <div className="mb-6">
      <DmxRigSelectField
        className=""
        label={switchesActiveRig ? 'Active DMX Rig:' : 'Preview DMX Rig:'}
        rigs={rigs}
        selectedRigId={selectedRigId}
        placeholder={switchesActiveRig ? 'Choose a rig' : undefined}
        disabled={busy}
        onChange={(id) => onRigChange(id || null)}
        selectClassName="border border-gray-300 dark:border-gray-600 rounded-sm px-3 py-2 bg-white dark:bg-gray-700 text-gray-900 dark:text-white min-w-[200px]"
      />
      <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
        {switchesActiveRig
          ? 'Only one rig can be active at a time, so choosing one here makes it the active rig.'
          : 'For actual DMX output set the target rig(s) in Settings.'}
      </p>
      {error && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400 mt-1">
          {error}
        </p>
      )}
    </div>
  )
}

export default DmxRigSelector
