import { afterEach, describe, expect, it, jest } from '@jest/globals'

// Stub electron window helpers so the phase broadcast is a no-op under test.
jest.mock('../../utils/windowUtils', () => ({
  sendToAllWindows: jest.fn(),
  hasBrowserWindows: () => false,
  mainRuntimeBroadcaster: { emit: jest.fn() },
}))

import { resetLogConfiguration, setLogSink, type LogEntry } from '../../../shared/logger'
import { ControllerGraph } from '../../controllers/ControllerGraph'
import { ChainFanout } from '../../controllers/ChainFanout'
import { VenueFrameProcessor } from '../../../photonics-dmx/controllers/VenueFrameProcessor'
import { MasterOutputState } from '../../../photonics-dmx/controllers/MasterOutputState'
import { OutputFaultHold } from '../../../photonics-dmx/controllers/OutputFaultHold'
import { SenderManager } from '../../../photonics-dmx/controllers/SenderManager'
import { playHandlerThatFailsToShutDown } from '../../../photonics-dmx/tests/helpers/handlerThatFailsToShutDown'
import { stubbedManager, stubConfig } from './lifecycleStub'
import { OutputPacing } from '../../../photonics-dmx/controllers/outputPacing'

/** A graph built over no active rigs, which leaves it one real rig chain. */
function builtGraph(chainFanout = new ChainFanout()): ControllerGraph {
  const config = stubConfig()
  const senderManager = new SenderManager(
    {
      broadcaster: { emit: () => {} },
      hasReceivers: () => false,
    },
    new OutputPacing(),
  )
  const graph = new ControllerGraph({
    getConfig: () => config,
    isRb3Enabled: () => false,
    isYargEnabled: () => false,
    isAudioEnabled: () => false,
    getSenderManager: () => senderManager,
    chainFanout,
    venueFrameProcessor: new VenueFrameProcessor(),
    masterOutput: new MasterOutputState(),
    faultHold: new OutputFaultHold(),
  })
  graph.buildChains()
  return graph
}

/**
 * When tearing controllers down during a restart fails and no shutdown is concurrently running,
 * the restart must abort and surface the failure instead of calling init() on top of a partially
 * torn-down graph, which would leave dangling listeners/timers publishing alongside the new ones.
 */
describe('ControllerManager restart when teardown fails', () => {
  let graph: ControllerGraph | null = null

  afterEach(() => {
    graph?.shutdownPublisherSafe()
    graph?.destroyClock()
    graph = null
    resetLogConfiguration()
    jest.restoreAllMocks()
  })

  it('aborts reinitialization and enters the failed phase when a rig chain fails to dispose', async () => {
    const entries: LogEntry[] = []
    setLogSink((entry) => {
      entries.push(entry)
    })
    graph = builtGraph()
    const [chain] = graph.getChains()
    const disposeFailure = new Error('cue handler failed to shut down')
    await playHandlerThatFailsToShutDown(chain, disposeFailure)
    const { manager, lifecycle, listeners, init } = stubbedManager({ graph })

    await expect(manager.restartControllers()).rejects.toThrow(/teardown failed/i)
    expect(listeners.yargRb3.disableRb3).toHaveBeenCalled()
    expect(entries).toContainEqual(
      expect.objectContaining({
        level: 'error',
        message: 'Error shutting down controllers:',
        data: [disposeFailure],
      }),
    )
    expect(init).not.toHaveBeenCalled()
    expect(lifecycle.phase).toBe('failed')
    expect(manager.getIsInitialized()).toBe(false)
  })

  it('blacks out the publisher, clears the strobe slot and stops the clock when a chain fails to dispose', async () => {
    const chainFanout = new ChainFanout()
    graph = builtGraph(chainFanout)
    const [chain] = graph.getChains()
    await playHandlerThatFailsToShutDown(chain, new Error('cue handler failed to shut down'))
    chainFanout.strobeState.setActive('fast', 'net')
    const publisher = graph.getDmxPublisher()
    if (!publisher) throw new Error('the built graph has no publisher')
    const publisherShutdown = jest.spyOn(publisher, 'shutdown')
    const destroyClock = jest.spyOn(graph, 'destroyClock')
    const { manager, init } = stubbedManager({ graph })

    await expect(manager.restartControllers()).rejects.toThrow(/teardown failed/i)

    expect(publisherShutdown).toHaveBeenCalled()
    expect(chainFanout.strobeState.getActive()).toBeNull()
    expect(destroyClock).toHaveBeenCalled()
    expect(init).not.toHaveBeenCalled()
  })
})
