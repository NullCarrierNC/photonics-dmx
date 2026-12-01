import { afterEach, describe, expect, it, jest } from '@jest/globals'
import {
  ListenerCoordinator,
  type ListenerCoordinatorDeps,
} from '../../controllers/ListenerCoordinator'
import { ChainFanout } from '../../controllers/ChainFanout'
import { RigChain } from '../../../photonics-dmx/controllers/RigChain'
import { noopRuntimeBroadcaster } from '../../../photonics-dmx/runtime/broadcaster'
import { createMockLightingConfig } from '../../../photonics-dmx/tests/helpers/testFixtures'
import { ManualTestClock } from '../../../photonics-dmx/tests/helpers/sequencerHarness'
import { OutputPacing } from '../../../photonics-dmx/controllers/outputPacing'

// A listener that publishes no venue state of its own, so every reset seen is the coordinator's.
jest.mock('../../../photonics-dmx/listeners/YARG/YargNetworkListener', () => {
  const { EventEmitter: Emitter } = jest.requireActual<typeof import('events')>('events')
  return {
    YargNetworkListener: class extends Emitter {
      start = (): Promise<void> => Promise.resolve()
      shutdown = (): Promise<void> => Promise.resolve()
    },
  }
})

let chain: RigChain | null = null
let coordinator: ListenerCoordinator | null = null

function makeCoordinator(
  setVenuePostProcessing: ListenerCoordinatorDeps['setVenuePostProcessing'],
): ListenerCoordinator {
  const rig = new RigChain({
    rigId: 'rig-under-test',
    config: createMockLightingConfig(),
    clock: new ManualTestClock(10),
    outputPacing: new OutputPacing(),
  })
  chain = rig
  const chainFanout = new ChainFanout()
  chainFanout.setChains([rig])
  return new ListenerCoordinator({
    getDmxLightManager: () => rig.dmxLightManager,
    getEffectsController: () => rig.sequencer,
    getRigChains: () => [rig],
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
    getFallbackCueTimeMs: () => 0,
    getCueMaxLifetimeMs: () => 0,
    setVenuePostProcessing,
    sendSenderError: () => {},
    sendToAllWindows: () => {},
    runtimeBroadcaster: noopRuntimeBroadcaster(),
    setCueHandlerRef: () => {},
    setRb3CueHandlerRef: () => {},
    getRb3ProcessingMode: () => 'cue',
    getLiveInput: () => null,
  })
}

afterEach(async () => {
  await coordinator?.disableYarg()
  chain?.dispose()
  coordinator = null
  chain = null
})

describe('ListenerCoordinator disableYarg', () => {
  it('resets the venue stage to Default', async () => {
    const setVenuePostProcessing = jest.fn<ListenerCoordinatorDeps['setVenuePostProcessing']>()
    coordinator = makeCoordinator(setVenuePostProcessing)
    await coordinator.enableYargInternal()
    expect(coordinator.getIsYargEnabled()).toBe(true)
    setVenuePostProcessing.mockClear()

    await coordinator.disableYarg()

    expect(setVenuePostProcessing).toHaveBeenCalledWith('Default')
  })
})
