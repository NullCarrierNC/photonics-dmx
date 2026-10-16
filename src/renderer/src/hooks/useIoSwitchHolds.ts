import { useAtomValue } from 'jotai'
import { dmxRigsAtom, dmxRigsLoadedAtom, myValidDmxLightsAtom } from '../atoms'
import type { LifecyclePhase } from '../../../shared/ipcTypes'
import { isLifecycleBusy, useLifecyclePhase } from './useLifecyclePhase'

export interface IoSwitchHolds {
  lifecyclePhase: LifecyclePhase
  /** The controller graph is mid-transition (restart, shutdown, failed, etc.), so all switches lock. */
  lifecycleLocked: boolean
  /** No light is configured, so nothing can start. */
  lightsNotConfigured: boolean
  /** No rig is active, so the controllers run an empty chain and nothing lights. */
  noActiveRig: boolean
  /** Why a held switch is held, for its tooltip, or null when only its own state holds it. */
  sharedHoldReason: string | null
  /**
   * No input can start, as no light is configured or the DMX Console holds the wire. The console
   * leaves the outputs free.
   */
  inputsNotReady: boolean
  /** Why a held input switch is held, for its tooltip, or null when only its own state holds it. */
  inputHoldReason: string | null
}

/** The holds the input and output switches share, wherever they are drawn. */
export function useIoSwitchHolds(): IoSwitchHolds {
  const validDmxLights = useAtomValue(myValidDmxLightsAtom)
  const rigs = useAtomValue(dmxRigsAtom)
  const rigsLoaded = useAtomValue(dmxRigsLoadedAtom)
  const lifecyclePhase = useLifecyclePhase()
  const lifecycleLocked = isLifecycleBusy(lifecyclePhase)
  const lightsNotConfigured = validDmxLights.length === 0
  const noActiveRig = rigsLoaded && !lightsNotConfigured && !rigs.some((rig) => rig.active)

  let sharedHoldReason: string | null = null
  if (lifecyclePhase === 'failed') {
    sharedHoldReason = 'The lighting controllers stopped after an error. Press Retry on the banner.'
  } else if (lifecycleLocked) {
    sharedHoldReason = 'The lighting controllers are starting or stopping.'
  } else if (lightsNotConfigured) {
    sharedHoldReason = 'Configure your lights in DMX Setup first.'
  }

  const consoleHoldsInputs = lifecyclePhase === 'consoleMode'
  const inputsNotReady = lightsNotConfigured || consoleHoldsInputs
  const inputHoldReason = consoleHoldsInputs
    ? 'Close the DMX Console before enabling an input.'
    : sharedHoldReason

  return {
    lifecyclePhase,
    lifecycleLocked,
    lightsNotConfigured,
    noActiveRig,
    sharedHoldReason,
    inputsNotReady,
    inputHoldReason,
  }
}
