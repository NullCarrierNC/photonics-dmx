/**
 * RB3 cue mode hands the processor manager the coordinator's two switch timer getters, each to its
 * own timer: the lighting range to the group rotation and the motion range to the motion re-roll.
 * The two ranges are set apart here, so a getter handed to the other timer fails.
 */
import { afterEach, describe, expect, it, jest } from '@jest/globals'
import type { ProcessorManagerConfig } from '../../../photonics-dmx/processors/ProcessorManager'

jest.mock('dgram', () => {
  const { FakeUdpSocket } = jest.requireActual<
    typeof import('../../../photonics-dmx/tests/helpers/fakeUdpSocket')
  >('../../../photonics-dmx/tests/helpers/fakeUdpSocket')
  return { createSocket: jest.fn(() => new FakeUdpSocket()) }
})
const mockManagerConfigs: Partial<ProcessorManagerConfig>[] = []
jest.mock('../../../photonics-dmx/processors/ProcessorManager', () => {
  const actual = jest.requireActual<
    typeof import('../../../photonics-dmx/processors/ProcessorManager')
  >('../../../photonics-dmx/processors/ProcessorManager')
  class RecordedProcessorManager extends actual.ProcessorManager {
    constructor(...args: ConstructorParameters<typeof actual.ProcessorManager>) {
      super(...args)
      mockManagerConfigs.push(args[1] ?? {})
    }
  }
  return { ...actual, ProcessorManager: RecordedProcessorManager }
})

import {
  ListenerCoordinator,
  type ListenerCoordinatorDeps,
} from '../../controllers/ListenerCoordinator'
import { ChainFanout } from '../../../photonics-dmx/controllers/ChainFanout'
import { noopRuntimeBroadcaster } from '../../../photonics-dmx/runtime/broadcaster'
import { RigChain } from '../../../photonics-dmx/controllers/RigChain'
import { ManualTestClock } from '../../../photonics-dmx/tests/helpers/sequencerHarness'
import { makeRig } from '../../../photonics-dmx/tests/helpers/multiRigFixtures'
import { OutputPacing } from '../../../photonics-dmx/controllers/outputPacing'

const LIGHTING = { min: 11, max: 13 }
const MOTION = { min: 3, max: 4 }

const chains: RigChain[] = []
const coordinators: ListenerCoordinator[] = []

function cueModeDeps(): ListenerCoordinatorDeps {
  const rig = makeRig({ id: 'four', frontCount: 4 })
  const chain = new RigChain({
    outputPacing: new OutputPacing(),
    rigId: rig.id,
    config: rig.config,
    clock: new ManualTestClock(),
    rigLabel: rig.name,
  })
  chains.push(chain)
  const chainFanout = new ChainFanout()
  chainFanout.setChains([chain])
  return {
    getDmxLightManager: () => chain.dmxLightManager,
    getEffectsController: () => chain.sequencer,
    getRigChains: () => [chain],
    getChainFanout: () => chainFanout,
    getMotionEnabled: () => false,
    getActiveYargMotionCueRef: () => null,
    getMotionCueMinimumHoldMs: () => 5000,
    getMotionCueProbabilityPercent: () => 100,
    getActiveRb3MotionCueRef: () => null,
    getRb3MotionCueMinimumHoldMs: () => 5000,
    getRb3MotionCueProbabilityPercent: () => 100,
    getRb3MotionCueDurationRangeSec: () => MOTION,
    getRb3LightingSwitchRangeSec: () => LIGHTING,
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
    getRb3ProcessingMode: () => 'cue',
  }
}

afterEach(async () => {
  for (const coordinator of coordinators.splice(0)) await coordinator.disableRb3()
  for (const chain of chains.splice(0)) chain.dispose()
  mockManagerConfigs.splice(0)
})

describe('RB3 cue mode switch timers', () => {
  it('hands each switch timer of the processor manager its own range', async () => {
    const coordinator = new ListenerCoordinator(cueModeDeps())
    coordinators.push(coordinator)

    expect(await coordinator.enableRb3Internal()).toEqual({ success: true })

    expect(mockManagerConfigs).toHaveLength(1)
    const [config] = mockManagerConfigs
    expect(config.mode).toBe('cue')
    expect(config.getRb3LightingSwitchRangeSec?.()).toEqual(LIGHTING)
    expect(config.getRb3MotionCueDurationRangeSec?.()).toEqual(MOTION)
  })
})
