import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { performance } from 'perf_hooks'

jest.mock('electron', () => ({
  app: { getPath: jest.fn(() => '/tmp/photonics-test') },
}))

jest.mock('../../utils/windowUtils', () => ({
  sendToAllWindows: jest.fn(),
  hasBrowserWindows: () => false,
  mainRuntimeBroadcaster: { emit: jest.fn() },
}))

import { DmxPublisher } from '../../../photonics-dmx/controllers/DmxPublisher'
import { RigChain } from '../../../photonics-dmx/controllers/RigChain'
import { ConfigStrobeType, type DmxRig } from '../../../photonics-dmx/types'
import { fakeSenderManager } from '../../../photonics-dmx/tests/helpers/fakeSenderManager'
import { ManualTestClock } from '../../../photonics-dmx/tests/helpers/sequencerHarness'
import {
  createMockLightingConfig,
  rgbLight,
} from '../../../photonics-dmx/tests/helpers/testFixtures'
import type { ControllerLifecycle } from '../../controllers/ControllerLifecycle'
import type { ControllerManager } from '../../controllers/ControllerManager'
import { listenerStub, restartGraph, stubbedManager } from './lifecycleStub'
import { OutputPacing } from '../../../photonics-dmx/controllers/outputPacing'

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

describe('an uncaught exception while a strobe holds the slot', () => {
  let clock: ManualTestClock
  let chain: RigChain
  let publisher: DmxPublisher
  let manager: ControllerManager
  let lifecycle: ControllerLifecycle
  let universe: Record<number, number>
  let releaseInputs: () => void
  let nowSpy: jest.SpiedFunction<typeof performance.now>

  /** Channels 1 to 5 after each frame, each frame long enough in real time for a step to run. */
  const frames = async (count: number): Promise<number[][]> => {
    const rows: number[][] = []
    for (let i = 0; i < count; i++) {
      clock.tick(10)
      await sleep(20)
      rows.push([1, 2, 3, 4, 5].map((channel) => universe[channel] ?? 0))
    }
    return rows
  }

  beforeEach(() => {
    clock = new ManualTestClock(10)
    nowSpy = jest.spyOn(performance, 'now').mockImplementation(() => clock.getCurrentTimeMs())
    const par = rgbLight({
      id: 'par',
      group: 'front',
      position: 1,
      isStrobeEnabled: true,
      channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, strobeChannel: 5 },
    })
    const config = createMockLightingConfig({
      numLights: 1,
      strobeType: ConfigStrobeType.AllCapable,
      frontLights: [par],
      backLights: [],
      strobeLights: [par],
    })
    chain = new RigChain({ outputPacing: new OutputPacing(), rigId: 'A', config, clock })
    universe = {}

    // The input stops outlast the frames below, so only the steps before them can darken the rig.
    const inputsStopped = new Promise<void>((resolve) => {
      releaseInputs = resolve
    })
    const listeners = listenerStub()
    listeners.yargRb3.disableYarg.mockImplementation(() => inputsStopped)
    listeners.yargRb3.disableRb3.mockImplementation(() => inputsStopped)
    listeners.audio.disableAudio.mockImplementation(() => inputsStopped)

    const graph = restartGraph()
    const stubbed = stubbedManager({ ownConsoleMode: true, graph, listeners })
    manager = stubbed.manager
    lifecycle = stubbed.lifecycle
    const sender = fakeSenderManager({
      getEnabledWireSenders: () => ['artnet'],
      send: (_wireId, buffer) => {
        for (const [channel, value] of Object.entries(buffer)) universe[Number(channel)] = value
        return Promise.resolve(true)
      },
    })
    publisher = new DmxPublisher(sender, null, manager.getChainFanout().strobeState, {
      outputPacing: new OutputPacing(),
      faultHold: manager.getFaultHold(),
    })
    jest.mocked(graph.getDmxPublisher).mockReturnValue(publisher)
    publisher.setRigChains([chain])
    publisher.updateActiveRigs([{ id: 'A', name: 'A', active: true, config } as DmxRig])
    manager.getChainFanout().setChains([chain])
  })

  afterEach(async () => {
    releaseInputs()
    await lifecycle.awaitFaultResponse()
    publisher.shutdown()
    chain.dispose()
    nowSpy.mockRestore()
  })

  it('takes a hardware strobe fixture dark at the blackout', async () => {
    chain.sequencer.setState(
      chain.dmxLightManager.getLights(['front'], ['all']),
      { red: 255, green: 255, blue: 255, intensity: 255, opacity: 1, blendMode: 'replace' },
      0,
    )
    await frames(5)
    manager.getChainFanout().strobeState.setActive('fast', 'net')
    expect((await frames(3)).at(-1)).toEqual([255, 255, 255, 255, 192])

    manager.handleUncaughtException(new Error('frame path threw'))
    const afterTheFault = await frames(10)

    expect(afterTheFault.slice(2)).toEqual(new Array(8).fill([0, 0, 0, 0, 0]))
  })
})
