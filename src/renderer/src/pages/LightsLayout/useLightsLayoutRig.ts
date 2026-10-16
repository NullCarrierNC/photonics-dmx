import { useEffect, useState } from 'react'
import type { LightingConfiguration } from '../../../../photonics-dmx/types'
import type { DmxRig } from '../../../../photonics-dmx/types'
import { getDmxRig, getDmxRigs, saveDmxRig } from '../../ipcApi'
import { orThrow } from '../../ipc/ipcResult'
import { createDefaultDmxRig, lightingConfigsEqual } from './lightsLayoutHelpers'
import { useToast } from '../../hooks/useToast'
import { reportRigListLoadFailure } from '../../utils/rigRouting'
import type { Dispatch, SetStateAction } from 'react'
import { createLogger } from '../../../../shared/logger'
const log = createLogger('useLightsLayoutRig')

type SetRigs = Dispatch<SetStateAction<DmxRig[]>>
type SetRigId = (id: string) => void

/**
 * The rig the page opens: the selection while it is on disk, otherwise an active rig, otherwise the
 * first rig. With `followActiveRig` a selection that is not active gives way to an active rig.
 */
function rigToOpen(
  rigs: readonly DmxRig[],
  selectedId: string | null,
  followActiveRig: boolean,
): string | null {
  const selected = rigs.find((rig) => rig.id === selectedId)
  const active = rigs.find((rig) => rig.active)
  if (selected && (selected.active || !followActiveRig || !active)) return selected.id
  return (active ?? rigs[0])?.id ?? null
}

/**
 * Mount-time rig list + default rig creation, and load selected rig when `activeRigId` changes.
 * `rigLoaded` holds true once the selected rig's read has answered with that rig.
 */
export function useLightsLayoutRig(
  activeRigId: string | null,
  setRigs: SetRigs,
  setActiveRigId: SetRigId,
  setActiveLightsConfig: Dispatch<SetStateAction<LightingConfiguration | null>>,
  { followActiveRig = false }: { followActiveRig?: boolean } = {},
): { rigName: string; setRigName: (name: string) => void; rigLoaded: boolean } {
  const { showToast } = useToast()
  const [rigName, setRigName] = useState('')
  const [loadedRigId, setLoadedRigId] = useState<string | null>(null)

  useEffect(() => {
    // A cleared effect stops before it writes, so a remount (StrictMode runs this twice) cannot
    // save a second default rig.
    let cancelled = false
    const loadRigs = async () => {
      try {
        const loadedRigs = await getDmxRigs()
        if (cancelled) return
        setRigs(loadedRigs || [])

        // A selection that is not on disk (deleted from Preferences while this page was closed)
        // is replaced like a missing one, so the page never edits a rig that no longer exists.
        const opened = rigToOpen(loadedRigs, activeRigId, followActiveRig)
        if (opened !== null && opened !== activeRigId) {
          setActiveRigId(opened)
        } else if (loadedRigs.length === 0) {
          const defaultRig = createDefaultDmxRig()
          orThrow(await saveDmxRig(defaultRig))
          if (cancelled) return
          setRigs([defaultRig])
          setActiveRigId(defaultRig.id)
        }
      } catch (error) {
        log.error('Failed to load DMX rigs:', error)
        if (cancelled) return
        reportRigListLoadFailure(showToast, error)
      }
    }

    void loadRigs()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount-only: load rigs once
  }, [setActiveRigId, setRigs])

  useEffect(() => {
    let cancelled = false
    const loadRigConfig = async () => {
      if (!activeRigId) return

      try {
        const rig = await getDmxRig(activeRigId)
        if (cancelled) return
        // A selection missing on disk stays held while the mount load above selects a rig on disk.
        if (!rig) {
          log.warn('No rig on disk for', activeRigId)
          return
        }
        setRigName(rig.name)
        // The form re-seeds from a new config, so an answer matching the config the page already
        // shows keeps it, along with any edit made before the read answered.
        setActiveLightsConfig((held) =>
          held !== null && lightingConfigsEqual(held, rig.config) ? held : rig.config,
        )
        setLoadedRigId(activeRigId)
      } catch (error) {
        log.error('Failed to load rig configuration:', error)
        if (cancelled) return
        const reason = error instanceof Error ? error.message : String(error)
        showToast(`Failed to load the rig. ${reason}`, 'error', 8000)
      }
    }

    if (activeRigId) {
      void loadRigConfig()
    }
    return () => {
      cancelled = true
    }
  }, [activeRigId, setActiveLightsConfig, showToast])

  return { rigName, setRigName, rigLoaded: activeRigId !== null && loadedRigId === activeRigId }
}
