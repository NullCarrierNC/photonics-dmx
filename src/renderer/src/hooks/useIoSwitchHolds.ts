import { useAtomValue } from 'jotai'
import {
  audioListenerEnabledAtom,
  dmxRigsAtom,
  dmxRigsLoadedAtom,
  myValidDmxLightsAtom,
  rb3eListenerEnabledAtom,
  yargListenerEnabledAtom,
} from '../atoms'
import type { LifecyclePhase } from '../../../shared/ipcTypes'
import { isLifecycleBusy, useLifecyclePhase } from './useLifecyclePhase'

type IoInput = 'yarg' | 'rb3' | 'audio'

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
  /** The tooltip for an input switch while it is held. */
  inputTitle: (input: IoInput) => string | undefined
  /** The tooltip for an output switch while it is held, given whether its output runs. */
  outputTitle: (running: boolean) => string | undefined
}

const INPUTS: readonly IoInput[] = ['yarg', 'rb3', 'audio']
const INPUT_NAMES: Record<IoInput, string> = { yarg: 'YARG', rb3: 'RB3E', audio: 'Audio' }

/**
 * Why a stopped input switch is held: the shared reason first, then the input already running,
 * since only one runs at a time.
 */
function heldInputReason(
  running: boolean,
  holdReason: string | null,
  lifecycleLocked: boolean,
  runningOther: string | null,
): string | undefined {
  if (lifecycleLocked) return holdReason ?? undefined
  if (running) return undefined
  if (holdReason) return holdReason
  if (runningOther) return `Only one input runs at a time. Turn off ${runningOther} first.`
  return undefined
}

/** The holds the input and output switches share, wherever they are drawn. */
export function useIoSwitchHolds(): IoSwitchHolds {
  const validDmxLights = useAtomValue(myValidDmxLightsAtom)
  const rigs = useAtomValue(dmxRigsAtom)
  const rigsLoaded = useAtomValue(dmxRigsLoadedAtom)
  const lifecyclePhase = useLifecyclePhase()
  const inputsRunning: Record<IoInput, boolean> = {
    yarg: useAtomValue(yargListenerEnabledAtom),
    rb3: useAtomValue(rb3eListenerEnabledAtom),
    audio: useAtomValue(audioListenerEnabledAtom),
  }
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

  const inputTitle = (input: IoInput): string | undefined => {
    const other = INPUTS.find((name) => name !== input && inputsRunning[name])
    return heldInputReason(
      inputsRunning[input],
      inputHoldReason,
      lifecycleLocked,
      other ? INPUT_NAMES[other] : null,
    )
  }
  const outputTitle = (running: boolean): string | undefined =>
    lifecycleLocked || (lightsNotConfigured && !running) ? sharedHoldReason ?? undefined : undefined

  return {
    lifecyclePhase,
    lifecycleLocked,
    lightsNotConfigured,
    noActiveRig,
    sharedHoldReason,
    inputsNotReady,
    inputHoldReason,
    inputTitle,
    outputTitle,
  }
}
