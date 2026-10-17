import React from 'react'
import type { PreviewRigStatus } from '../hooks/useDmxPreview'
import { noActiveRigMessage, type RigModePrefs } from '../utils/rigMessages'

interface PreviewRigStatusMessageProps {
  status: PreviewRigStatus
  rigModePrefs: RigModePrefs
  className?: string
}

/** What a preview says while it has no rig to draw: loading, a failed read, or no active rig. */
const PreviewRigStatusMessage: React.FC<PreviewRigStatusMessageProps> = ({
  status,
  rigModePrefs,
  className = '',
}) => {
  if (status === 'ready') return null
  if (status === 'failed') {
    return (
      <p role="alert" className={`text-red-600 dark:text-red-400 ${className}`}>
        Could not load the rig to preview.
      </p>
    )
  }
  return (
    <p className={`text-gray-600 dark:text-gray-400 ${className}`}>
      {status === 'loading' ? 'Loading the rig…' : noActiveRigMessage(rigModePrefs)}
    </p>
  )
}

export default PreviewRigStatusMessage
