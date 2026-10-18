import { ConfigStrobeType, type LightingConfiguration } from '../../photonics-dmx/types'
import type { ClockSource } from '../../photonics-dmx/controllers/sequencer/Clock'
import { RigChain } from './RigChain'

const NO_RIG_CHAIN_ID = 'empty'

/** The one chain the controller graph runs while no rig is active. It has no lights. */
export function buildNoRigChain(clock: ClockSource): RigChain {
  const config: LightingConfiguration = {
    numLights: 0,
    lightLayout: { id: 'default-layout', label: 'Default Layout' },
    strobeType: ConfigStrobeType.None,
    frontLights: [],
    backLights: [],
    strobeLights: [],
  }
  return new RigChain({ rigId: NO_RIG_CHAIN_ID, config, clock, isPrimary: true })
}

/** True when the chains drive no active rig, with only the no-rig chain or none built. */
export function drivesNoRig(chains: readonly Pick<RigChain, 'rigId'>[]): boolean {
  return chains.every((chain) => chain.rigId === NO_RIG_CHAIN_ID)
}

/** True when the graph is built and runs only the no-rig chain. */
export function runsNoRigChain(chains: readonly Pick<RigChain, 'rigId'>[]): boolean {
  return chains.length > 0 && drivesNoRig(chains)
}

/** Why an input refuses to start while no rig is active. The window names the input. */
export const NO_ACTIVE_RIG_REFUSAL = 'No rig is active, so it cannot start.'
