import { useRef, useState } from 'react'
import { useAtom, useAtomValue } from 'jotai'
import { dmxRigsAtom, lightingPrefsAtom, previewRigIdAtom } from '../atoms'
import { getDmxRig, saveDmxRig } from '../ipcApi'
import { restartErrorOf, restartFailureMessage, wasRefused } from '../ipc/ipcResult'
import { useActivePreviewRigs } from './useActivePreviewRigs'
import type { DmxRig } from '../../../photonics-dmx/types'
import { createLogger } from '../../../shared/logger'

const log = createLogger('usePreviewRigPicker')

export interface PreviewRigPicker {
  rigs: DmxRig[]
  selectedRigId: string | null
  onRigChange: (rigId: string | null) => void
  /** Picking a rig makes it the active rig, since only one may be active. */
  switchesActiveRig: boolean
  /** A switch of the active rig is under way, which restarts the controllers. */
  busy: boolean
  error: string | null
  /**
   * Whether the page shows the picker: always with Advanced Mode, and without it while picking a
   * rig makes it the active rig, so a rig can be made active in either mode.
   */
  offered: boolean
}

/**
 * The rig picker DMX Preview and Cue Simulation share. With several active rigs allowed it picks
 * which active rig to preview. With one allowed it lists every rig, and picking one makes it the
 * active rig, which main applies by deactivating the others in the same write. The rig is re-read
 * from main for that write, so a calibration main saved since the list was read stays on the rig.
 */
export function usePreviewRigPicker(): PreviewRigPicker {
  const prefs = useAtomValue(lightingPrefsAtom)
  const allowMultiple = prefs.allowMultipleActiveRigs ?? false
  const advancedMode = prefs.advancedModeEnabled ?? false
  const activeRigs = useActivePreviewRigs()
  const [allRigs, setAllRigs] = useAtom(dmxRigsAtom)
  const [selectedRigId, setSelectedRigId] = useAtom(previewRigIdAtom)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // A rig write restarts the controllers, so a pick that lands inside one is turned away.
  const writing = useRef(false)

  if (allowMultiple) {
    return {
      rigs: activeRigs,
      selectedRigId,
      onRigChange: setSelectedRigId,
      switchesActiveRig: false,
      busy: false,
      error: null,
      offered: advancedMode,
    }
  }

  const activate = async (rigId: string): Promise<void> => {
    const rig = allRigs.find((r) => r.id === rigId)
    if (!rig || writing.current) return
    if (rig.active) {
      setSelectedRigId(rigId)
      return
    }
    writing.current = true
    setBusy(true)
    setError(null)
    try {
      const stored = await getDmxRig(rigId)
      if (!stored) {
        setError(`Could not make ${rig.name} the active rig. It is not saved.`)
        return
      }
      const result = await saveDmxRig({ ...stored, active: true })
      if (wasRefused(result)) {
        log.error(`Refused to make ${rig.name} the active rig:`, result.error)
        setError(`Could not make ${rig.name} the active rig. ${result.error ?? ''}`.trim())
        return
      }
      setAllRigs((prev) => prev.map((r) => ({ ...r, active: r.id === rigId })))
      setSelectedRigId(rigId)
      const restartError = restartErrorOf(result)
      if (restartError) setError(restartFailureMessage(restartError))
    } catch (err) {
      log.error(`Failed to make ${rig.name} the active rig:`, err)
      setError(`Could not make ${rig.name} the active rig.`)
    } finally {
      writing.current = false
      setBusy(false)
    }
  }

  return {
    rigs: allRigs,
    selectedRigId: allRigs.find((r) => r.active)?.id ?? null,
    onRigChange: (rigId) => {
      if (rigId) void activate(rigId)
    },
    switchesActiveRig: true,
    busy,
    error,
    offered: true,
  }
}
