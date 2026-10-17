import { useEffect, useState } from 'react'
import { atom, useStore } from 'jotai'
import { getActiveRigs } from '../ipcApi'
import { previewRigIdAtom, resolveLastUsedRigId } from '../atoms'
import { registerIpcListener } from '../utils/ipcHelpers'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import type { DmxRig } from '../../../photonics-dmx/types'
import { createLogger } from '../../../shared/logger'

const log = createLogger('useActivePreviewRigs')

type Store = ReturnType<typeof useStore>

/** Whether main has said which rigs are active: pending until it does, failed if it never has. */
export const activeRigsReadAtom = atom<'pending' | 'read' | 'failed'>('pending')

/** Moves the shared preview rig id onto one of `activeRigs` when it is not on one, and returns it. */
export function holdPreviewRigToActive(store: Store, activeRigs: readonly DmxRig[]): string | null {
  const current = store.get(previewRigIdAtom)
  const resolved = resolveLastUsedRigId(
    current,
    activeRigs.map((r) => r.id),
  )
  if (resolved !== current) {
    store.set(previewRigIdAtom, resolved)
  }
  return resolved
}

/**
 * The active rigs, with the shared preview rig id held to one of them. They are read on mount,
 * after every controller restart and after every rig save or delete, so a window that stays open
 * follows a change of active rig made anywhere. DMX Preview, Cue Simulation and the preview window
 * all resolve the rig here, so they agree on it whether or not the picker is showing.
 */
export function useActivePreviewRigs(): DmxRig[] {
  const [rigs, setRigs] = useState<DmxRig[]>([])
  const store = useStore()

  useEffect(() => {
    let unmounted = false
    let latestRead = 0
    const read = async (): Promise<void> => {
      const thisRead = ++latestRead
      try {
        const activeRigs = await getActiveRigs()
        // Only the newest read applies, so an older answer cannot move the rig back.
        if (unmounted || thisRead !== latestRead) return
        setRigs(activeRigs)
        holdPreviewRigToActive(store, activeRigs)
        store.set(activeRigsReadAtom, 'read')
      } catch (error) {
        log.error('Failed to load the active rigs:', error)
        if (!unmounted && store.get(activeRigsReadAtom) === 'pending') {
          store.set(activeRigsReadAtom, 'failed')
        }
      }
    }

    void read()
    const stopRestart = registerIpcListener(RENDERER_RECEIVE.CONTROLLERS_RESTARTED, () => {
      void read()
    })
    const stopRigs = registerIpcListener(RENDERER_RECEIVE.DMX_RIGS_CHANGED, () => {
      void read()
    })
    return () => {
      unmounted = true
      stopRestart()
      stopRigs()
    }
  }, [store])

  return rigs
}
