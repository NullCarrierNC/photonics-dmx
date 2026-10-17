import * as React from 'react'
import { useEffect, useState } from 'react'
import { ErrorBoundary } from '../components/ErrorBoundary'
import { LiveLightsDmxPreview } from '../components/LiveDmxPreview'
import { useActivePreviewRigs } from '../hooks/useActivePreviewRigs'
import { useDmxPreview } from '../hooks/useDmxPreview'
import { getPrefs } from '../ipcApi'
import PreviewRigStatusMessage from '../components/PreviewRigStatusMessage'
import type { RigModePrefs } from '../utils/rigMessages'
import { createLogger } from '../../../shared/logger'

const log = createLogger('DmxPreviewWindow')

/**
 * The rig mode preferences, read from main when the window opens and whenever it gains focus, since
 * this window holds no copy of the preferences. Null until a read answers.
 */
function useRigModePrefs(): { prefs: RigModePrefs | null; failed: boolean } {
  const [prefs, setPrefs] = useState<RigModePrefs | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let closed = false
    const read = (): void => {
      getPrefs()
        .then(({ advancedModeEnabled, allowMultipleActiveRigs }) => {
          if (!closed) setPrefs({ advancedModeEnabled, allowMultipleActiveRigs })
        })
        .catch((error) => {
          log.error('Failed to read the rig mode preferences:', error)
          if (!closed) setFailed(true)
        })
    }
    read()
    window.addEventListener('focus', read)
    return () => {
      closed = true
      window.removeEventListener('focus', read)
    }
  }, [])

  return { prefs, failed }
}

/** The live 2D / 3D preview on its own, for the rig the main window has selected. */
const DmxPreviewContent: React.FC = () => {
  useActivePreviewRigs()
  const { selectedRig, rigConfig, status } = useDmxPreview()
  const rigMode = useRigModePrefs()

  if (selectedRig === null || rigConfig === null) {
    // Naming the controls that make a rig active waits for the preferences that decide them.
    let shown = status
    if (status === 'none' && rigMode.prefs === null) shown = rigMode.failed ? 'failed' : 'loading'
    return <PreviewRigStatusMessage status={shown} rigModePrefs={rigMode.prefs ?? {}} />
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
