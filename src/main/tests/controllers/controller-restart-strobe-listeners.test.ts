import { afterEach, describe, expect, it, jest } from '@jest/globals'

jest.mock('electron', () => ({
  app: { getPath: jest.fn(() => '/tmp/photonics-test') },
}))

jest.mock('../../utils/copyDefaultData', () => ({ copyDefaultData: jest.fn(async () => {}) }))

jest.mock('../../utils/windowUtils', () => ({
  sendToAllWindows: jest.fn(),
  hasBrowserWindows: () => false,
  mainRuntimeBroadcaster: { emit: jest.fn() },
}))

import { ControllerGraph } from '../../controllers/ControllerGraph'
import { ChainFanout } from '../../controllers/ChainFanout'
import { buildDomainChainHandlers } from '../../controllers/cueRuntimeDomains'
import { MasterOutputState } from '../../../photonics-dmx/controllers/MasterOutputState'
import { OutputFaultHold } from '../../../photonics-dmx/controllers/OutputFaultHold'
import { SenderManager } from '../../../photonics-dmx/controllers/SenderManager'
import { VenueFrameProcessor } from '../../../photonics-dmx/controllers/VenueFrameProcessor'
import { noopRuntimeBroadcaster } from '../../../photonics-dmx/runtime/broadcaster'
import { stubConfig, stubbedManager } from './lifecycleStub'
import { OutputPacing } from '../../../photonics-dmx/controllers/outputPacing'

const registryInit = {
  initializeCueRegistry: jest.fn(async () => {}),
  initializeEffectLoader: jest.fn(async () => {}),
  initializeNodeCueLoader: jest.fn(async () => {}),
}

describe('YARG cue handlers across controller restarts', () => {
  let graph: ControllerGraph | null = null

  afterEach(() => {
    graph?.shutdownPublisherSafe()
    graph?.destroyClock()
    graph = null
  })

  it('leaves no Strobes Disabled listener on the shared strobe slot after each restart', async () => {
    const chainFanout = new ChainFanout()
    const senderManager = new SenderManager(
      {
        broadcaster: { emit: () => {} },
        hasReceivers: () => false,
      },
      new OutputPacing(),
    )
    const config = Object.assign(
      stubConfig({ cueDomains: { yarg: {}, yargMotion: {}, rb3: {}, rb3Motion: {} } }),
      { updateCueDomain: jest.fn(async () => {}) },
    )
    const builtGraph = new ControllerGraph({
      getConfig: () => config,
      isRb3Enabled: () => false,
      isYargEnabled: () => true,
      isAudioEnabled: () => false,
      getSenderManager: () => senderManager,
      chainFanout,
      faultHold: new OutputFaultHold(),
      venueFrameProcessor: new VenueFrameProcessor(),
      masterOutput: new MasterOutputState(),
    })
    graph = builtGraph
    const { manager } = stubbedManager({ graph: builtGraph, ownInit: { registryInit, config } })
    const strobeState = chainFanout.strobeState

    const enableYarg = (): void => {
      const primary = buildDomainChainHandlers('yarg', builtGraph.getChains(), {
        getMotionEnabled: () => true,
        getMotionCueMinimumHoldMs: () => 0,
        getMotionCueProbabilityPercent: () => 100,
        getActiveMotionCueRef: () => null,
        runtimeBroadcaster: noopRuntimeBroadcaster(),
        strobeState,
        starPowerShows: chainFanout.starPowerShows,
        lookHeld: chainFanout.lookHeld,
        replaceExisting: true,
      })
      builtGraph.setCueHandler(primary)
    }
    const disableYarg = (): void => {
      for (const chain of builtGraph.getChains()) {
        chain.cueHandlers.yarg?.shutdown()
        chain.cueHandlers.yarg = null
      }
      builtGraph.setCueHandler(null)
    }

    const afterRestart: number[] = []
    for (let cycle = 0; cycle < 4; cycle++) {
      await manager.restartControllers()
      afterRestart.push(strobeState.listenerCount('outputDisabled'))
      enableYarg()
      disableYarg()
    }

    expect(afterRestart).toEqual([0, 0, 0, 0])
  })
})
