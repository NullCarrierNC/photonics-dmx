import * as React from 'react'
import { useEffect, useRef, useState } from 'react'
import { useAtomValue } from 'jotai'
import { ErrorBoundary } from '../components/ErrorBoundary'
import { LiveLightsDmxPreview } from '../components/LiveDmxPreview'
import LightsDmxPreview from '../components/LightsDmxPreview'
import { useActivePreviewRigs } from '../hooks/useActivePreviewRigs'
import { useDmxPreview } from '../hooks/useDmxPreview'
import { useIpcPreviewSender } from '../hooks/useIpcPreviewSender'
import { useRigDmxValues } from '../hooks/useRigDmxValues'
import { getDmxRig, getPrefs } from '../ipcApi'
import { consolePreviewRigIdAtom } from '../atoms'
import PreviewRigStatusMessage from '../components/PreviewRigStatusMessage'
import type { DmxRig } from '../../../photonics-dmx/types'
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

/**
 * The DMX Console's rig while the console page is open, drawn as that page draws it: the values the
 * console sends, with no brightness scaling, since console output bypasses it.
 */
const ConsolePreviewContent: React.FC<{ rigId: string }> = ({ rigId }) => {
  // Undefined until the read answers, null when main holds no such rig.
  const [rig, setRig] = useState<DmxRig | null | undefined>(undefined)
  const [failed, setFailed] = useState(false)
  const [dmxValues, setDmxValues] = useState<Record<number, number>>({})
  // The parent keys this component by rig, so the id never changes under it.
  const rigIdRef = useRef(rigId)

  useIpcPreviewSender()
  useRigDmxValues(rigIdRef, setDmxValues)

  useEffect(() => {
    let closed = false
    getDmxRig(rigId).then(
      (read) => {
        if (!closed) setRig(read ?? null)
      },
      (error: unknown) => {
        log.error('Failed to load the console rig:', error)
        if (!closed) setFailed(true)
      },
    )
    return () => {
      closed = true
    }
  }, [rigId])

  if (failed || rig === null) return <PreviewRigStatusMessage status="failed" rigModePrefs={{}} />
  if (rig === undefined) return <PreviewRigStatusMessage status="loading" rigModePrefs={{}} />

  return (
    <>
      <p className="text-sm text-gray-600 dark:text-gray-400">{rig.name} (DMX Console)</p>
      <LightsDmxPreview lightingConfig={rig.config} dmxValues={dmxValues} />
    </>
  )
}

const DmxPreviewWindow: React.FC = () => {
  const consoleRigId = useAtomValue(consolePreviewRigIdAtom)

  useEffect(() => {
    document.title = 'DMX Preview - Photonics'
  }, [])

  return (
    <div className="h-screen bg-gray-100 dark:bg-gray-900 text-gray-900 dark:text-gray-200 overflow-y-auto p-4">
      <ErrorBoundary name="DmxPreview">
        {consoleRigId !== null ? (
          <ConsolePreviewContent key={consoleRigId} rigId={consoleRigId} />
        ) : (
          <DmxPreviewContent />
        )}
      </ErrorBoundary>
    </div>
  )
}

export default DmxPreviewWindow
