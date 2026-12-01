import * as dgram from 'dgram'
import { afterEach, describe, expect, it, jest } from '@jest/globals'

jest.mock('dgram', () => {
  const { FakeUdpSocket } = jest.requireActual<
    typeof import('../../../photonics-dmx/tests/helpers/fakeUdpSocket')
  >('../../../photonics-dmx/tests/helpers/fakeUdpSocket')
  return { createSocket: jest.fn((options: unknown) => new FakeUdpSocket(options)) }
})

jest.mock('electron', () => ({
  ipcMain: { on: jest.fn(), removeListener: jest.fn(), handle: jest.fn() },
}))

import { ipcMain } from 'electron'
import {
  ListenerCoordinator,
  type ListenerCoordinatorDeps,
} from '../../controllers/ListenerCoordinator'
import { AudioController, type AudioControllerDeps } from '../../controllers/AudioController'
import { ChainFanout } from '../../controllers/ChainFanout'
import { noopRuntimeBroadcaster } from '../../../photonics-dmx/runtime/broadcaster'
import { RigChain } from '../../../photonics-dmx/controllers/RigChain'
import {
  createMockLightingConfig,
  rgbLight,
} from '../../../photonics-dmx/tests/helpers/testFixtures'
import { buildNoRigChain } from '../../controllers/noRigChain'
import { ManualTestClock } from '../../../photonics-dmx/tests/helpers/sequencerHarness'
import type { ProcessingMode } from '../../../photonics-dmx/processors/ProcessorManager'
import type { ConfigurationManager } from '../../../services/configuration/ConfigurationManager'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import { OutputPacing } from '../../../photonics-dmx/controllers/outputPacing'

const NO_RIG = expect.stringMatching(/no rig is active/i)

const chainsBuilt: RigChain[] = []

/** The chains the graph runs with no rig active, and none while it is torn down. */
const NO_RIG_CHAINS: [string, () => RigChain[]][] = [
  [
    'the no-rig chain',
    () => {
      const chain = buildNoRigChain(new ManualTestClock(), new OutputPacing())
      chainsBuilt.push(chain)
      return [chain]
    },
  ],
  ['no chain', () => []],
]

function listenerDeps(
  chains: RigChain[],
  mode: ProcessingMode = 'cue',
): ListenerCoordinatorDeps & { sendToAllWindows: jest.Mock } {
  const chainFanout = new ChainFanout()
  chainFanout.setChains(chains)
  return {
    getDmxLightManager: () => chains[0]?.dmxLightManager ?? null,
    getEffectsController: () => chains[0]?.sequencer ?? null,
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

function sentOn(deps: { sendToAllWindows: jest.Mock }, channel: string): unknown[] {
  return deps.sendToAllWindows.mock.calls
    .filter(([sent]) => sent === channel)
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
    await coordinator.disableYarg()
    await coordinator.disableRb3()
  }
  for (const chain of chainsBuilt.splice(0)) chain.dispose()
  jest.clearAllMocks()
})

describe.each(NO_RIG_CHAINS)('starting an input with %s', (_, chains) => {
  it('refuses YARG, binds no socket and turns its switch off', async () => {
    const deps = listenerDeps(chains())
    const coordinator = coordinatorFor(deps)

    const result = await coordinator.enableYarg(true, async () => {})

    expect(result).toEqual({ success: false, error: NO_RIG })
    expect(coordinator.getIsYargEnabled()).toBe(false)
    expect(dgram.createSocket).not.toHaveBeenCalled()
    expect(sentOn(deps, RENDERER_RECEIVE.YARG_ERROR)).toEqual([
      expect.objectContaining({ message: NO_RIG, autoDisabled: true }),
    ])
  })

  it.each<ProcessingMode>(['cue', 'direct'])(
    'refuses RB3E in %s mode, binds no socket and turns its switch off',
    async (mode) => {
      const deps = listenerDeps(chains(), mode)
      const coordinator = coordinatorFor(deps)

      const result = await coordinator.enableRb3(true, async () => {})

      expect(result).toEqual({ success: false, error: NO_RIG })
      expect(coordinator.getIsRb3Enabled()).toBe(false)
      expect(dgram.createSocket).not.toHaveBeenCalled()
      expect(sentOn(deps, RENDERER_RECEIVE.RB3_ERROR)).toEqual([
        expect.objectContaining({ message: NO_RIG, autoDisabled: true }),
      ])
    },
  )

  it('refuses audio and takes no audio frames', async () => {
    const sendToAllWindows = jest.fn()
    const controller = new AudioController({
      getDmxLightManager: () => null,
      getEffectsController: () => null,
      getRigChains: chains,
      getChainFanout: () => new ChainFanout(),
      config: {} as ConfigurationManager,
      sendToAllWindows,
      runtimeBroadcaster: noopRuntimeBroadcaster(),
      getLiveInput: () => null,
    } satisfies AudioControllerDeps)

    const result = await controller.enableAudio(true, async () => {})

    expect(result).toEqual({ success: false, error: NO_RIG })
    expect(controller.getIsAudioEnabled()).toBe(false)
    expect(ipcMain.on).not.toHaveBeenCalled()
    expect(sendToAllWindows).not.toHaveBeenCalledWith(
      RENDERER_RECEIVE.AUDIO_ENABLED_CHANGED,
      expect.anything(),
    )
  })
})

describe('starting an input with a rig whose id is empty', () => {
  it('starts YARG', async () => {
    const config = createMockLightingConfig({
      numLights: 1,
      frontLights: [rgbLight({ id: 'front-1', group: 'front', position: 1 })],
      backLights: [],
      strobeLights: [],
    })
    const chain = new RigChain({
      outputPacing: new OutputPacing(),
      rigId: 'empty',
      config,
      clock: new ManualTestClock(),
    })
    chainsBuilt.push(chain)
    const coordinator = coordinatorFor(listenerDeps([chain]))

    const result = await coordinator.enableYarg(true, async () => {})

    expect(result).toEqual({ success: true })
    expect(coordinator.getIsYargEnabled()).toBe(true)
  })
})
