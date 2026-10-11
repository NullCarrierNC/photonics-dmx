import * as React from 'react'
import { useEffect } from 'react'
import { ErrorBoundary } from '../components/ErrorBoundary'
import { LiveLightsDmxPreview } from '../components/LiveDmxPreview'
import { useActivePreviewRigs } from '../hooks/useActivePreviewRigs'
import { useDmxPreview } from '../hooks/useDmxPreview'

/** The live 2D / 3D preview on its own, for the rig the main window has selected. */
const DmxPreviewContent: React.FC = () => {
  useActivePreviewRigs()
  const { selectedRig, rigConfig } = useDmxPreview()

  if (selectedRig === null || rigConfig === null) {
    return (
      <p className="text-gray-600 dark:text-gray-400">
        No active rigs configured. Create and activate a rig in Lights Layout to see DMX preview.
      </p>
    )
  }

  return (
    <>
      <p className="text-sm text-gray-600 dark:text-gray-400">{selectedRig.name}</p>
      <LiveLightsDmxPreview lightingConfig={rigConfig} />
    </>
  )
}

const DmxPreviewWindow: React.FC = () => {
  useEffect(() => {
    document.title = 'DMX Preview - Photonics'
  }, [])

  return (
    <div className="h-screen bg-gray-100 dark:bg-gray-900 text-gray-900 dark:text-gray-200 overflow-y-auto p-4">
      <ErrorBoundary name="DmxPreview">
        <DmxPreviewContent />
      </ErrorBoundary>
    </div>
  )
}

export default DmxPreviewWindow
