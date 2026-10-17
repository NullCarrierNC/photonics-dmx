import { useEffect, useRef, useState } from 'react'
import { useAtomValue, useSetAtom, useStore } from 'jotai'
import { dmxValuesAtom, previewRigIdAtom } from '@renderer/atoms'
import { registerIpcListener } from '../utils/ipcHelpers'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import { getActiveRigs, getDmxRig } from '../ipcApi'
import { activeRigsReadAtom, holdPreviewRigToActive } from './useActivePreviewRigs'
import { useRigDmxValues } from './useRigDmxValues'
import { useIpcPreviewSender } from './useIpcPreviewSender'
import type { DmxRig, LightingConfiguration } from '../../../photonics-dmx/types'
import { createLogger } from '../../../shared/logger'
const log = createLogger('useDmxPreview')

export type PreviewRigStatus = 'loading' | 'ready' | 'none' | 'failed'

/**
 * Shared hook for DMX preview: rig loading, IPC sender lifecycle, and DMX value listening.
 * Enables the IPC sender when a rig is loaded; does not disable on unmount to avoid data-flow
 * gaps during page transitions and Strict Mode remounts. Backend treats SENDER_ENABLE as idempotent.
 *
 * After CONTROLLERS_RESTARTED it holds the preview rig to the active set the restart left, then
 * refreshes that rig's config so fixture params (invertPan, invertTilt, tiltStageDeg, etc.) always
 * match the runtime publisher config.
 *
 * Writes incoming DMX buffers to `dmxValuesAtom` without subscribing to it, so mounting this hook
 * does not re-render the page on every DMX frame. The surfaces that draw live values subscribe
 * themselves (see LiveDmxPreview).
 */
export function useDmxPreview(): {
  selectedRig: DmxRig | null
  rigConfig: LightingConfiguration | null
  status: PreviewRigStatus
} {
  const selectedRigId = useAtomValue(previewRigIdAtom)
  const activeRigsRead = useAtomValue(activeRigsReadAtom)
  // The newest answer for a rig id: the rig, undefined when main holds no such rig, or a failure.
  const [rigRead, setRigRead] = useState<{ rigId: string; rig?: DmxRig; failed?: true } | null>(
    null,
  )
  const setDmxValues = useSetAtom(dmxValuesAtom)
  const store = useStore()

  // Keep a ref so the DMX value flush always reads the latest rigId
  const selectedRigIdRef = useRef(selectedRigId)
  useEffect(() => {
    selectedRigIdRef.current = selectedRigId
  }, [selectedRigId])

  // The preview stream runs while any view needs it, this one included.
  useIpcPreviewSender()

  useEffect(() => {
    let cancelled = false
    const loadRigConfig = async (rigId: string) => {
      try {
        const rig = await getDmxRig(rigId)
        if (!cancelled) setRigRead({ rigId, rig })
      } catch (error) {
        log.error('Failed to load rig configuration:', error)
        if (!cancelled) setRigRead({ rigId, failed: true })
      }
    }

    if (selectedRigId) void loadRigConfig(selectedRigId)
    return () => {
      cancelled = true
    }
  }, [selectedRigId])

  // A restart may have changed which rigs are active, and the publisher may use an updated fixture
  // config (new invertTilt, tiltStageDeg, panStageDeg, etc.). The preview rig is held to the new
  // active set first, then re-fetched so the preview decodes wire DMX with the same parameters the
  // publisher used to produce it. A rig the selection moved off by then is not applied.
  useEffect(() => {
    const handleControllersRestarted = async () => {
      try {
        const rigId = holdPreviewRigToActive(store, await getActiveRigs())
        if (!rigId) return
        const rig = await getDmxRig(rigId)
        if (rig && store.get(previewRigIdAtom) === rigId) setRigRead({ rigId, rig })
      } catch (err) {
        log.error('useDmxPreview: failed to refresh rig config after restart', err)
      }
    }

    return registerIpcListener(RENDERER_RECEIVE.CONTROLLERS_RESTARTED, () => {
      void handleControllersRestarted()
    })
  }, [store])

  // Publish the selected rig's live buffer into the atom the preview surfaces read.
  useRigDmxValues(selectedRigIdRef, setDmxValues)

  const read = rigRead !== null && rigRead.rigId === selectedRigId ? rigRead : null
  const selectedRig = read?.rig ?? null
  return {
    selectedRig,
    rigConfig: selectedRig?.config ?? null,
    status: previewRigStatus(selectedRigId, activeRigsRead, read),
  }
}

/**
 * Where the preview rig stands: loading until main has answered which rigs are active and sent the
 * preview rig, none when no rig is active or main holds no such rig, failed when a read fails.
 */
function previewRigStatus(
  rigId: string | null,
  activeRigsRead: 'pending' | 'read' | 'failed',
  read: { rig?: DmxRig; failed?: true } | null,
): PreviewRigStatus {
  if (rigId === null) {
    if (activeRigsRead === 'pending') return 'loading'
    return activeRigsRead === 'failed' ? 'failed' : 'none'
  }
  if (read === null) return 'loading'
  if (read.failed) return 'failed'
  return read.rig ? 'ready' : 'none'
}
