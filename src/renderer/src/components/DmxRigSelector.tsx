import React from 'react'
import { useAtomValue } from 'jotai'
import { DmxRigSelectField } from './DmxRigSelectField'
import { dmxRigsLoadFailedAtom, dmxRigsLoadedAtom } from '../atoms'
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
  const rigsLoaded = useAtomValue(dmxRigsLoadedAtom)
  const rigsLoadFailed = useAtomValue(dmxRigsLoadFailedAtom)
  // With no active rig to preview the page says where to make one active.
  if (rigs.length === 0 && !switchesActiveRig) return null
  if (rigs.length === 0) {
    let message = 'Loading the rigs…'
    if (rigsLoaded) message = 'No rigs configured. Create a rig in DMX Setup to see DMX preview.'
    else if (rigsLoadFailed) message = 'Could not load the rigs.'
    return (
      <div className="mb-6">
        <p className="text-sm text-gray-600 dark:text-gray-400">{message}</p>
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
          : 'For actual DMX output set the target rig(s) in Preferences.'}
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
