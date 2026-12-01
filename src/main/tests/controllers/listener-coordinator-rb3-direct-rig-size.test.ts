import * as dgram from 'dgram'
import { afterEach, describe, expect, it, jest } from '@jest/globals'
import {
  ListenerCoordinator,
  type ListenerCoordinatorDeps,
} from '../../controllers/ListenerCoordinator'
import { ChainFanout } from '../../../photonics-dmx/controllers/ChainFanout'
import { noopRuntimeBroadcaster } from '../../../photonics-dmx/runtime/broadcaster'
import { RigChain } from '../../../photonics-dmx/controllers/RigChain'
import type { ProcessingMode } from '../../../photonics-dmx/processors/ProcessorManager'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import { ManualTestClock } from '../../../photonics-dmx/tests/helpers/sequencerHarness'
import { makeRig, type RigSpec } from '../../../photonics-dmx/tests/helpers/multiRigFixtures'
import { OutputPacing } from '../../../photonics-dmx/controllers/outputPacing'

jest.mock('dgram', () => {
  const { FakeUdpSocket } = jest.requireActual<
    typeof import('../../../photonics-dmx/tests/helpers/fakeUdpSocket')
  >('../../../photonics-dmx/tests/helpers/fakeUdpSocket')
  return { createSocket: jest.fn(() => new FakeUdpSocket()) }
})

const chainsBuilt: RigChain[] = []

/** A rig numbered the way the layout editor numbers one: front lights first, then back. */
function chainFor(spec: RigSpec): RigChain {
  const rig = makeRig(spec)
  const frontCount = rig.config.frontLights.length
  rig.config.backLights = rig.config.backLights.map((light, index) => ({
    ...light,
    position: frontCount + index + 1,
  }))
  const chain = new RigChain({
    outputPacing: new OutputPacing(),
    rigId: rig.id,
    config: rig.config,
    clock: new ManualTestClock(),
    rigLabel: rig.name,
  })
  chainsBuilt.push(chain)
  return chain
}

function makeDeps(
  chains: RigChain[],
  mode: ProcessingMode = 'direct',
): ListenerCoordinatorDeps & { sendToAllWindows: jest.Mock } {
  const chainFanout = new ChainFanout()
  chainFanout.setChains(chains)
  return {
    getDmxLightManager: () => chains[0].dmxLightManager,
    getEffectsController: () => chains[0].sequencer,
    getRigChains: () => chains,
    getChainFanout: () => chainFanout,
    getMotionEnabled: () => false,
    getActiveYargMotionCueRef: () => null,
    getMotionCueMinimumHoldMs: () => 5000,
    getMotionCueProbabilityPercent: () => 100,
    getActiveRb3MotionCueRef: () => null,
    getRb3MotionCueMinimumHoldMs: () => 5000,
    getRb3MotionCueProbabilityPercent: () => 100,
    getRb3MotionCueDurationRangeSec: () => ({ min: 5, max: 20 }),
    getRb3LightingSwitchRangeSec: () => ({ min: 5, max: 20 }),
    getRb3RotationEnabled: () => true,
    getFallbackCueTimeMs: () => 20000,
    getCueMaxLifetimeMs: () => 0,
    setVenuePostProcessing: jest.fn(),
    sendSenderError: jest.fn(),
    sendToAllWindows: jest.fn(),
    runtimeBroadcaster: noopRuntimeBroadcaster(),
    getLiveInput: () => null,
    setCueHandlerRef: jest.fn(),
    setRb3CueHandlerRef: jest.fn(),
    getRb3ProcessingMode: () => mode,
  }
}

function rb3Errors(deps: { sendToAllWindows: jest.Mock }): unknown[] {
  return deps.sendToAllWindows.mock.calls
    .filter(([channel]) => channel === RENDERER_RECEIVE.RB3_ERROR)
    .map(([, payload]) => payload)
}

const coordinators: ListenerCoordinator[] = []

function coordinatorFor(deps: ListenerCoordinatorDeps): ListenerCoordinator {
  const coordinator = new ListenerCoordinator(deps)
  coordinators.push(coordinator)
  return coordinator
}

afterEach(async () => {
  for (const coordinator of coordinators.splice(0)) {
    await coordinator.disableRb3()
  }
  for (const chain of chainsBuilt.splice(0)) chain.dispose()
  jest.clearAllMocks()
})

describe('RB3 direct mode on a rig under four lights', () => {
  it('refuses to start and tells every window why, with the switch off', async () => {
    const deps = makeDeps([chainFor({ id: 'small', name: 'Desk', frontCount: 3 })])
    const coordinator = coordinatorFor(deps)

    const result = await coordinator.enableRb3Internal()

    expect(result).toEqual({ success: false, error: expect.stringContaining('Desk') })
    expect(coordinator.getIsRb3Enabled()).toBe(false)
    expect(dgram.createSocket).not.toHaveBeenCalled()
    expect(rb3Errors(deps)).toEqual([
      expect.objectContaining({
        autoDisabled: true,
        message: expect.stringMatching(/at least 4 lights.*has 3/),
      }),
    ])
  })

  it('refuses when no active rig has four lights', async () => {
    const deps = makeDeps([
      chainFor({ id: 'a', frontCount: 2 }),
      chainFor({ id: 'b', frontCount: 1, backCount: 1 }),
    ])
    const coordinator = coordinatorFor(deps)

    const result = await coordinator.enableRb3Internal()

    expect(result.success).toBe(false)
    expect(coordinator.getIsRb3Enabled()).toBe(false)
  })

  it('starts on a four-light rig', async () => {
    const deps = makeDeps([chainFor({ id: 'four', frontCount: 4 })])
    const coordinator = coordinatorFor(deps)

    expect(await coordinator.enableRb3Internal()).toEqual({ success: true })
    expect(rb3Errors(deps)).toEqual([])
  })

  it('starts cue mode on a rig under four lights', async () => {
    const deps = makeDeps([chainFor({ id: 'small', frontCount: 2 })], 'cue')
    const coordinator = coordinatorFor(deps)

    expect(await coordinator.enableRb3Internal()).toEqual({ success: true })
  })
})

describe('RB3 direct mode on a rig it drives in part', () => {
  it('names the positions it drives on a rig of six lights', async () => {
    const deps = makeDeps([chainFor({ id: 'six', name: 'Stage', frontCount: 4, backCount: 2 })])
    const coordinator = coordinatorFor(deps)

    expect(await coordinator.enableRb3Internal()).toEqual({ success: true })
    expect(rb3Errors(deps)).toEqual([
      {
        type: 'rig-partly-driven',
        severity: 'warning',
        message: 'Direct mode drives 4 of the 6 lights on rig "Stage", at positions 1, 2, 3 and 4.',
      },
    ])
  })

  it('names the positions it drives on a rig of more than eight lights', async () => {
    const deps = makeDeps([chainFor({ id: 'ten', name: 'Wall', frontCount: 5, backCount: 5 })])
    const coordinator = coordinatorFor(deps)

    await coordinator.enableRb3Internal()

    expect(rb3Errors(deps)).toEqual([
      expect.objectContaining({
        message: expect.stringContaining('drives 8 of the 10 lights on rig "Wall"'),
      }),
    ])
  })

  it('says which rig it leaves dark beside one it drives', async () => {
    const deps = makeDeps([
      chainFor({ id: 'main', name: 'Main', frontCount: 8 }),
      chainFor({ id: 'side', name: 'Side', frontCount: 2 }),
    ])
    const coordinator = coordinatorFor(deps)

    expect(await coordinator.enableRb3Internal()).toEqual({ success: true })
    expect(rb3Errors(deps)).toEqual([
      expect.objectContaining({
        severity: 'warning',
        message: 'Direct mode leaves rig "Side" dark, which has 2 of the 4 lights it needs.',
      }),
    ])
  })

  it('says nothing about a rig of four or eight lights', async () => {
    const deps = makeDeps([
      chainFor({ id: 'four', frontCount: 4 }),
      chainFor({ id: 'eight', frontCount: 4, backCount: 4 }),
    ])
    const coordinator = coordinatorFor(deps)

    await coordinator.enableRb3Internal()

    expect(rb3Errors(deps)).toEqual([])
  })
})
