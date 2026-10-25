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
import { fixedAccessory, smokeMachine } from '../../../photonics-dmx/tests/helpers/accessories'
import {
  createMockLightingConfig,
  rgbLight,
} from '../../../photonics-dmx/tests/helpers/testFixtures'
import type { DmxRig } from '../../../photonics-dmx/types'
import type { ControllerManager } from '../../controllers/ControllerManager'
import type { ControllerLifecycle } from '../../controllers/ControllerLifecycle'
import { stubConfig, stubbedManager } from './lifecycleStub'
import { OutputPacing } from '../../../photonics-dmx/controllers/outputPacing'

const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

const SMOKE = 100
const FAN = 101

const ACCESSORIES = [smokeMachine({ maxDurationMs: 60_000 }), fixedAccessory()]

function initConfig() {
  return Object.assign(stubConfig({ cueDomains: {} }), {
    updateCueDomain: jest.fn(async () => {}),
  })
}

const registryInit = {
  initializeCueRegistry: jest.fn(async () => {}),
  initializeEffectLoader: jest.fn(async () => {}),
  initializeNodeCueLoader: jest.fn(async () => {}),
}

describe('an uncaught exception while accessories write', () => {
  let manager: ControllerManager
  let lifecycle: ControllerLifecycle
  let publisher: DmxPublisher
  let universe: Record<number, number>

  const accessoryChannels = (): number[] => [universe[SMOKE] ?? -1, universe[FAN] ?? -1]

  beforeEach(async () => {
    const stubbed = stubbedManager({ ownInit: { registryInit, config: initConfig() } })
    manager = stubbed.manager
    lifecycle = stubbed.lifecycle
    universe = {}
    const sender = fakeSenderManager({
      getEnabledWireSenders: () => ['artnet'],
      send: (_wireId, buffer) => {
        for (const [channel, value] of Object.entries(buffer)) universe[Number(channel)] = value
        return Promise.resolve(true)
      },
    })
    publisher = new DmxPublisher(
      sender,
      new LightStateManager(),
      manager.getChainFanout().strobeState,
      {
        outputPacing: new OutputPacing(),
        faultHold: manager.getFaultHold(),
        masterOutput: manager.getMasterOutput(),
        accessoryOutput: manager.getAccessoryOutput(),
      },
    )
    const light = rgbLight({ id: 'front-1', group: 'front', position: 1 })
    const config = createMockLightingConfig({
      numLights: 1,
      frontLights: [light],
      backLights: [],
      strobeLights: [],
    })
    publisher.updateActiveRigs([{ id: 'A', name: 'A', active: true, config } as DmxRig])
    manager.setAccessories(ACCESSORIES)
    publisher.publish(new Map())

    expect(manager.getAccessoryRuntime().test('smoke-1', 'down')).toEqual({ success: true })
    await settle()
    expect(accessoryChannels()).toEqual([255, 40])
  })

  afterEach(async () => {
    await lifecycle.awaitFaultResponse()
    manager.getAccessoryRuntime().stopAll()
    publisher.shutdown()
  })

  it('takes a running burst and a fixed accessory to 0 on the wire', async () => {
    manager.handleUncaughtException(new Error('frame path threw'))
    await lifecycle.awaitFaultResponse()
    await settle()

    expect(accessoryChannels()).toEqual([0, 0])
    expect(manager.getAccessoryRuntime().getStates()).toEqual([
      { id: 'smoke-1', phase: 'idle', remainingMs: 0 },
    ])
  })

  it('keeps the accessory channels at 0 while the fault holds', async () => {
    manager.handleUncaughtException(new Error('frame path threw'))
    await lifecycle.awaitFaultResponse()

    const master = manager.getMasterOutput()
    master.setBlackout(true)
    master.setBlackout(false)
    master.setAccessoriesOutputEnabled(false)
    master.setAccessoriesOutputEnabled(true)
    manager.setAccessories([...ACCESSORIES])
    manager.getAccessoryRuntime().test('smoke-1', 'down')
    await settle()

    expect(accessoryChannels()).toEqual([0, 0])
  })

  it('writes the accessories again once a restart lifts the fault', async () => {
    manager.handleUncaughtException(new Error('frame path threw'))
    await lifecycle.awaitFaultResponse()

    await manager.restartControllers()
    publisher.publish(new Map())
    await settle()

    expect(manager.getLifecyclePhase()).toBe('running')
    expect(accessoryChannels()).toEqual([0, 40])
  })
})
