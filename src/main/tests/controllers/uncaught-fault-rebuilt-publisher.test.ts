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

import { fakeSenderManager } from '../../../photonics-dmx/tests/helpers/fakeSenderManager'
import {
  createMockLightingConfig,
  rgbLight,
} from '../../../photonics-dmx/tests/helpers/testFixtures'
import type { DmxRig, RGBIO } from '../../../photonics-dmx/types'
import type { ControllerGraph } from '../../controllers/ControllerGraph'
import { lifecycleAt, senderLifecycleStub, stubConfig, stubbedManager } from './lifecycleStub'

const LIT: RGBIO = { red: 255, green: 0, blue: 0, intensity: 255, opacity: 1, blendMode: 'replace' }

const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

const registryInit = {
  initializeCueRegistry: jest.fn(async () => {}),
  initializeEffectLoader: jest.fn(async () => {}),
  initializeNodeCueLoader: jest.fn(async () => {}),
}

describe('a publisher built while a fault holds the outputs', () => {
  let graph: ControllerGraph | null = null

  afterEach(() => {
    graph?.shutdownPublisherSafe()
    graph?.destroyClock()
    graph = null
  })

  it('keeps every wire dark through a published look', async () => {
    const universe: Record<number, number> = {}
    const sender = fakeSenderManager({
      getEnabledWireSenders: () => ['artnet'],
      send: (_wireId, buffer) => {
        Object.assign(universe, buffer)
        return Promise.resolve(true)
      },
    })
    const senders = senderLifecycleStub()
    senders.getSenderManager.mockReturnValue(sender)
    const config = Object.assign(
      stubConfig({ cueDomains: { yarg: {}, yargMotion: {}, rb3: {}, rb3Motion: {} } }),
      { updateCueDomain: jest.fn(async () => {}) },
    )
    const stubbed = stubbedManager({
      lifecycle: lifecycleAt('initializing'),
      initialized: false,
      ownGraph: true,
      senders,
      ownInit: { registryInit, config },
    })
    const { manager, lifecycle } = stubbed
    const builtGraph = stubbed.graph
    graph = builtGraph
    await manager.init()
    manager.handleUncaughtException(new Error('frame path threw'))
    await lifecycle.awaitFaultResponse()

    builtGraph.disposeChainsForRestart()
    builtGraph.shutdownPublisher()
    builtGraph.destroyClock()
    builtGraph.clearBuildRefs()
    builtGraph.buildChains()
    const rebuilt = builtGraph.getDmxPublisher()
    if (!rebuilt) throw new Error('the rebuilt graph has no publisher')
    const light = rgbLight({ id: 'front-1', group: 'front', position: 1 })
    const rigConfig = createMockLightingConfig({
      numLights: 1,
      frontLights: [light],
      backLights: [],
      strobeLights: [],
    })
    rebuilt.updateActiveRigs([
      { id: 'A', name: 'A', active: true, config: rigConfig, outputs: ['artnet'] } as DmxRig,
    ])
    rebuilt.publish(new Map([['front-1', LIT]]))
    await settle()

    expect(lifecycle.phase).toBe('failed')
    expect(Object.values(universe).filter((value) => value !== 0)).toEqual([])
  })
})
