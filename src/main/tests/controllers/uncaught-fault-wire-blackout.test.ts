import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'

jest.mock('electron', () => ({
  app: { getPath: jest.fn(() => '/tmp/photonics-test') },
}))

jest.mock('../../utils/copyDefaultData', () => ({ copyDefaultData: jest.fn(async () => {}) }))

jest.mock('../../utils/windowUtils', () => ({
  sendToAllWindows: jest.fn(),
  hasBrowserWindows: () => false,
  mainRuntimeBroadcaster: { emit: jest.fn() },
}))

import { DmxPublisher } from '../../../photonics-dmx/controllers/DmxPublisher'
import { LightStateManager } from '../../../photonics-dmx/controllers/sequencer/LightStateManager'
import { fakeSenderManager } from '../../../photonics-dmx/tests/helpers/fakeSenderManager'
import {
  createMockLightingConfig,
  rgbLight,
} from '../../../photonics-dmx/tests/helpers/testFixtures'
import type { DmxRig, RGBIO, WireSenderId } from '../../../photonics-dmx/types'
import type { ControllerManager } from '../../controllers/ControllerManager'
import { FAULT_HELD_MESSAGE, type ControllerLifecycle } from '../../controllers/ControllerLifecycle'
import { restartGraph, stubConfig, stubbedManager } from './lifecycleStub'
import { OutputPacing } from '../../../photonics-dmx/controllers/outputPacing'

const LIT: RGBIO = { red: 255, green: 0, blue: 0, intensity: 255, opacity: 1, blendMode: 'replace' }

const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

const registryInit = {
  initializeCueRegistry: jest.fn(async () => {}),
  initializeEffectLoader: jest.fn(async () => {}),
  initializeNodeCueLoader: jest.fn(async () => {}),
}

describe('an uncaught exception while the cue path delivers nothing', () => {
  let manager: ControllerManager
  let lifecycle: ControllerLifecycle
  let publisher: DmxPublisher
  let lastFrame: Map<WireSenderId, Record<number, number>>

  beforeEach(() => {
    lastFrame = new Map()
    const sender = fakeSenderManager({
      getEnabledWireSenders: () => ['artnet', 'sacn'],
      send: (wireId, buffer) => {
        lastFrame.set(wireId, { ...buffer })
        return Promise.resolve(true)
      },
    })
    const graph = restartGraph()
    const config = Object.assign(stubConfig({ cueDomains: {} }), {
      updateCueDomain: jest.fn(async () => {}),
    })
    const stubbed = stubbedManager({ graph, ownInit: { registryInit, config } })
    manager = stubbed.manager
    lifecycle = stubbed.lifecycle
    publisher = new DmxPublisher(
      sender,
      new LightStateManager(),
      manager.getChainFanout().strobeState,
      {
        outputPacing: new OutputPacing(),
        masterOutput: manager.getMasterOutput(),
        faultHold: manager.getFaultHold(),
      },
    )
    jest.mocked(graph.getDmxPublisher).mockReturnValue(publisher)
    const light = rgbLight({ id: 'front-1', group: 'front', position: 1 })
    const rigConfig = createMockLightingConfig({
      numLights: 1,
      frontLights: [light],
      backLights: [],
      strobeLights: [],
    })
    publisher.updateActiveRigs([
      { id: 'A', name: 'A', active: true, config: rigConfig, outputs: ['artnet'] } as DmxRig,
    ])
    publisher.publish(new Map([['front-1', LIT]]))
    expect(Object.values(lastFrame.get('artnet') ?? {})).toContain(255)
  })

  afterEach(() => {
    publisher.shutdown()
  })

  it('sends every enabled output a full-universe blackout', async () => {
    manager.handleUncaughtException(new Error('frame path threw'))
    await lifecycle.awaitFaultResponse()

    for (const wireId of ['artnet', 'sacn'] as const) {
      const frame = lastFrame.get(wireId) ?? {}
      expect(Object.keys(frame)).toHaveLength(512)
      expect(Object.values(frame).filter((value) => value !== 0)).toEqual([])
    }
  })

  const litChannels = (wireId: WireSenderId): number[] =>
    Object.values(lastFrame.get(wireId) ?? {}).filter((value) => value !== 0)

  it('keeps the wire dark when the master output changes during the fault', async () => {
    manager.handleUncaughtException(new Error('frame path threw'))
    await lifecycle.awaitFaultResponse()

    const master = manager.getMasterOutput()
    master.setBlackout(true)
    master.setBlackout(false)
    master.setStrobeOutputEnabled(false)
    master.setStrobeOutputEnabled(true)
    master.setAccessoriesOutputEnabled(false)
    master.setAccessoriesOutputEnabled(true)
    await settle()

    expect(litChannels('artnet')).toEqual([])
  })

  it('keeps the wire dark through a new frame, a strobe change and a sender start', async () => {
    manager.handleUncaughtException(new Error('frame path threw'))
    await lifecycle.awaitFaultResponse()

    publisher.publish(new Map([['front-1', LIT]]))
    manager.getChainFanout().strobeState.setActive('fast', 'net')
    await settle()
    expect(litChannels('artnet')).toEqual([])

    lastFrame.delete('artnet')
    publisher.onWireSenderStarted('artnet')
    expect(Object.keys(lastFrame.get('artnet') ?? {})).toHaveLength(512)
    expect(litChannels('artnet')).toEqual([])
  })

  it('lights the rig again once a restart rebuilds the graph', async () => {
    manager.handleUncaughtException(new Error('frame path threw'))
    await lifecycle.awaitFaultResponse()
    publisher.publish(new Map([['front-1', LIT]]))

    await manager.restartControllers()

    expect(manager.getLifecyclePhase()).toBe('running')
    expect(litChannels('artnet')).toContain(255)
  })
})

describe('an uncaught exception while a restart tears down', () => {
  it('holds the rebuilt publisher dark and answers the restart with the held fault', async () => {
    const lastFrame = new Map<WireSenderId, Record<number, number>>()
    const sender = fakeSenderManager({
      getEnabledWireSenders: () => ['artnet'],
      send: (wireId, buffer) => {
        lastFrame.set(wireId, { ...buffer })
        return Promise.resolve(true)
      },
    })
    const graph = restartGraph()
    const config = Object.assign(stubConfig({ cueDomains: {} }), {
      updateCueDomain: jest.fn(async () => {}),
    })
    const { manager, lifecycle, senders } = stubbedManager({
      graph,
      ownInit: { registryInit, config },
    })
    const light = rgbLight({ id: 'front-1', group: 'front', position: 1 })
    const rigConfig = createMockLightingConfig({
      numLights: 1,
      frontLights: [light],
      backLights: [],
      strobeLights: [],
    })
    const newPublisher = (): DmxPublisher => {
      const built = new DmxPublisher(
        sender,
        new LightStateManager(),
        manager.getChainFanout().strobeState,
        {
          outputPacing: new OutputPacing(),
          masterOutput: manager.getMasterOutput(),
          faultHold: manager.getFaultHold(),
        },
      )
      built.updateActiveRigs([
        { id: 'A', name: 'A', active: true, config: rigConfig, outputs: ['artnet'] } as DmxRig,
      ])
      return built
    }
    let current: DmxPublisher | null = newPublisher()
    jest.mocked(graph.getDmxPublisher).mockImplementation(() => current)
    jest.mocked(graph.shutdownPublisher).mockImplementation(() => current?.shutdown())
    jest.mocked(graph.clearBuildRefs).mockImplementation(() => {
      current = null
    })
    jest.mocked(graph.buildChains).mockImplementation(() => {
      current = newPublisher()
    })
    // The old publisher is shut down by now, and closing the senders takes a while.
    senders.resetSenderForControllerRestart.mockImplementation(async () => {
      manager.handleUncaughtException(new Error('a timer threw while the senders closed'))
      await new Promise((resolve) => setTimeout(resolve, 20))
    })

    const answer = await manager.restartControllers().then(
      () => 'restarted',
      (error: Error) => error.message,
    )
    await lifecycle.awaitFaultResponse()
    current!.publish(new Map([['front-1', LIT]]))
    await settle()

    expect(Object.values(lastFrame.get('artnet') ?? {}).filter((v) => v !== 0)).toEqual([])
    expect(lifecycle.phase).toBe('failed')
    expect(answer).toBe(FAULT_HELD_MESSAGE)
    current!.shutdown()
  })
})
