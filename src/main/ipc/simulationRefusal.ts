/**
 * Simulations dispatch through the rig a live input drives, so a simulation request is refused
 * while YARG, RB3E or audio is enabled, while the DMX Console holds the wire, while the
 * controllers are held failed, while they restart or shut down, and while no rig is active.
 */
import type { ControllerManager } from '../controllers/ControllerManager'
import { phaseRefusal } from '../controllers/ControllerLifecycle'
import { runsNoRigChain } from '../controllers/noRigChain'
import { liveInput, type LiveInput } from '../../shared/liveInput'

/** The answer a simulation request gets when it cannot run. */
export type SimulationRefusal = { success: false; error: string }

/** What the refusals read on the controller manager. */
type SimulationRefusalHost = Pick<
  ControllerManager,
  | 'getIsRb3Enabled'
  | 'getIsYargEnabled'
  | 'getIsAudioEnabled'
  | 'getLifecyclePhase'
  | 'getChainFanout'
>

export const SIMULATION_UNAVAILABLE: SimulationRefusal = {
  success: false,
  error: 'The lighting controllers are restarting or shutting down. Try again in a moment.',
}

/** The input that owns the rig, from the inputs the host runs. */
export function hostLiveInput(host: SimulationRefusalHost): LiveInput | null {
  return liveInput({
    yarg: host.getIsYargEnabled(),
    rb3: host.getIsRb3Enabled(),
    audio: host.getIsAudioEnabled(),
  })
}

/** Why the rig belongs to something besides a simulation, the console aside. */
export function chainsHeldRefusal(host: SimulationRefusalHost): SimulationRefusal | null {
  const live = hostLiveInput(host)
  if (live) return { success: false, error: `Disable ${live} before simulating cues` }
  const refusal = phaseRefusal(host.getLifecyclePhase())
  if (refusal === 'failed') {
    return { success: false, error: 'Restart the lighting controllers before simulating cues' }
  }
  return refusal ? SIMULATION_UNAVAILABLE : null
}

/** Why a simulation request cannot run now, or null when it can. */
export function simulationRefusal(host: SimulationRefusalHost): SimulationRefusal | null {
  if (!hostLiveInput(host) && host.getLifecyclePhase() === 'consoleMode') {
    return { success: false, error: 'Close the DMX Console before simulating cues' }
  }
  const held = chainsHeldRefusal(host)
  if (held) return held
  if (runsNoRigChain(host.getChainFanout().getChains())) {
    return { success: false, error: 'Activate a rig before simulating cues' }
  }
  return null
}
