import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'

jest.mock('electron', () => ({
  app: { getPath: jest.fn(() => '/tmp/photonics-test') },
}))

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
import type { ControllerLifecycle } from '../../controllers/ControllerLifecycle'
import { restartGraph, stubbedManager } from './lifecycleStub'

const LIT: RGBIO = { red: 255, green: 0, blue: 0, intensity: 255, opacity: 1, blendMode: 'replace' }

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
    const stubbed = stubbedManager({ graph })
    manager = stubbed.manager
    lifecycle = stubbed.lifecycle
    publisher = new DmxPublisher(sender, new LightStateManager(), undefined, {
      masterOutput: manager.getMasterOutput(),
    })
    jest.mocked(graph.getDmxPublisher).mockReturnValue(publisher)
    const light = rgbLight({ id: 'front-1', group: 'front', position: 1 })
    const config = createMockLightingConfig({
      numLights: 1,
      frontLights: [light],
      backLights: [],
      strobeLights: [],
    })
    publisher.updateActiveRigs([
      { id: 'A', name: 'A', active: true, config, outputs: ['artnet'] } as DmxRig,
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

  it('keeps the wire dark when the master output changes during the fault', async () => {
    manager.handleUncaughtException(new Error('frame path threw'))
    await lifecycle.awaitFaultResponse()

    manager.getMasterOutput().setBlackout(true)
    manager.getMasterOutput().setBlackout(false)

    expect(Object.values(lastFrame.get('artnet') ?? {}).filter((value) => value !== 0)).toEqual([])
  })
})
