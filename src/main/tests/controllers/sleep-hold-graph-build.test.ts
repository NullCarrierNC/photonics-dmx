import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { EventEmitter } from 'node:events'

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
import { OutputPacing } from '../../../photonics-dmx/controllers/outputPacing'
import { LightStateManager } from '../../../photonics-dmx/controllers/sequencer/LightStateManager'
import { fakeSenderManager } from '../../../photonics-dmx/tests/helpers/fakeSenderManager'
import {
  createMockLightingConfig,
  rgbLight,
} from '../../../photonics-dmx/tests/helpers/testFixtures'
import type { DmxRig, RGBIO, WireSenderId } from '../../../photonics-dmx/types'
import type { ControllerManager } from '../../controllers/ControllerManager'
import { PowerAndSession } from '../../powerAndSession'
import { restartGraph, stubConfig, stubbedManager } from './lifecycleStub'

const LIT: RGBIO = { red: 255, green: 0, blue: 0, intensity: 255, opacity: 1, blendMode: 'replace' }
const WIRES: WireSenderId[] = ['artnet', 'sacn']

describe('a graph build while the machine sleeps', () => {
  let manager: ControllerManager
  let publisher: DmxPublisher
  let powerMonitor: EventEmitter
  let lastFrame: Map<WireSenderId, Record<number, number>>

  const isZeroUniverse = (wireId: WireSenderId): boolean => {
    const frame = lastFrame.get(wireId) ?? {}
    return Object.keys(frame).length === 512 && Object.values(frame).every((value) => value === 0)
  }
  const isLit = (wireId: WireSenderId): boolean =>
    Object.values(lastFrame.get(wireId) ?? {}).includes(255)

  beforeEach(() => {
    lastFrame = new Map()
    const sender = fakeSenderManager({
      getEnabledWireSenders: () => WIRES,
      send: (wireId, buffer) => {
        lastFrame.set(wireId, { ...buffer })
        return Promise.resolve(true)
      },
    })
    const graph = restartGraph()
    const config = Object.assign(stubConfig({ cueDomains: {} }), {
      updateCueDomain: jest.fn(async () => {}),
    })
    const registryInit = {
      initializeCueRegistry: jest.fn(async () => {}),
      initializeEffectLoader: jest.fn(async () => {}),
      initializeNodeCueLoader: jest.fn(async () => {}),
    }
    manager = stubbedManager({ graph, ownInit: { registryInit, config } }).manager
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
    const rigConfig = createMockLightingConfig({
      numLights: 1,
      frontLights: [rgbLight({ id: 'front-1', group: 'front', position: 1 })],
      backLights: [],
      strobeLights: [],
    })
    publisher.updateActiveRigs([
      { id: 'A', name: 'A', active: true, config: rigConfig, outputs: WIRES } as DmxRig,
    ])
    powerMonitor = new EventEmitter()
    new PowerAndSession({
      app: new EventEmitter(),
      powerMonitor,
      powerSaveBlocker: { start: () => 1, stop: () => {} },
      onWireOutputsChanged: () => {},
      hasEnabledWireOutputs: () => true,
      pauseSendFailureCounts: () => {},
      restartSendFailureCounts: () => {},
      faultHold: manager.getFaultHold(),
      shutdown: () => {},
    })
    publisher.publish(new Map([['front-1', LIT]]))
    expect(WIRES.filter(isLit)).toEqual(WIRES)
  })

  afterEach(() => {
    publisher.shutdown()
  })

  it('keeps the zero universe on every wire until the machine wakes', async () => {
    powerMonitor.emit('suspend')
    publisher.publish(new Map([['front-1', LIT]]))

    await manager.restartControllers()

    expect(manager.getLifecyclePhase()).toBe('running')
    expect(WIRES.filter(isZeroUniverse)).toEqual(WIRES)

    powerMonitor.emit('resume')

    expect(WIRES.filter(isLit)).toEqual(WIRES)
  })
})
