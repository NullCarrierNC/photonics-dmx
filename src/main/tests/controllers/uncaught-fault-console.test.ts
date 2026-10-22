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
import type { DmxRig } from '../../../photonics-dmx/types'
import { ManualTestClock } from '../../../photonics-dmx/tests/helpers/sequencerHarness'
import { fixedAccessory, smokeMachine } from '../../../photonics-dmx/tests/helpers/accessories'
import {
  createMockLightingConfig,
  rgbLight,
} from '../../../photonics-dmx/tests/helpers/testFixtures'
import type { ControllerManager } from '../../controllers/ControllerManager'
import type { ControllerLifecycle } from '../../controllers/ControllerLifecycle'
import { sendToAllWindows } from '../../utils/windowUtils'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import { restartGraph, stubbedManager } from './lifecycleStub'
import { OutputPacing } from '../../../photonics-dmx/controllers/outputPacing'

const UNMAPPED = 100
const FAN = 101
const SMOKE = 102

describe('an uncaught exception while the DMX console is open', () => {
  let clock: ManualTestClock
  let chain: RigChain
  let publisher: DmxPublisher
  let manager: ControllerManager
  let lifecycle: ControllerLifecycle
  let universe: Record<number, number>
  let publisherSender: {
    getEnabledWireSenders: () => string[]
    isIpcEnabled: () => boolean
    sendIpc: () => void
    send: (wireId: string, buffer: Record<number, number>) => Promise<boolean>
  }
  let nowSpy: jest.SpiedFunction<typeof performance.now>

  const run = async (frames: number): Promise<void> => {
    for (let i = 0; i < frames; i++) {
      clock.tick(10)
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
  }

  beforeEach(async () => {
    clock = new ManualTestClock(10)
    nowSpy = jest.spyOn(performance, 'now').mockImplementation(() => clock.getCurrentTimeMs())
    const light = rgbLight({
      id: 'front-1',
      group: 'front',
      position: 1,
      channels: { red: 1, green: 2, blue: 3, masterDimmer: 4 } as never,
    })
    const config = createMockLightingConfig({
      numLights: 1,
      frontLights: [light],
      backLights: [],
      strobeLights: [],
    })
    chain = new RigChain({ outputPacing: new OutputPacing(), rigId: 'A', config, clock })
    universe = {}
    const sender: typeof publisherSender = {
      getEnabledWireSenders: () => ['artnet'],
      isIpcEnabled: () => false,
      sendIpc: () => {},
      send: (_wireId: string, buffer: Record<number, number>) => {
        for (const [channel, value] of Object.entries(buffer)) universe[Number(channel)] = value
        return Promise.resolve(true)
      },
    }
    publisherSender = sender

    const graph = restartGraph()
    const stubbed = stubbedManager({
      ownConsoleMode: true,
      graph,
      init: async () => {},
    })
    manager = stubbed.manager
    lifecycle = stubbed.lifecycle
    publisher = new DmxPublisher(sender as never, null, manager.getChainFanout().strobeState, {
      outputPacing: new OutputPacing(),
      faultHold: manager.getFaultHold(),
      masterOutput: manager.getMasterOutput(),
      accessoryOutput: manager.getAccessoryOutput(),
    })
    jest.mocked(graph.getDmxPublisher).mockReturnValue(publisher)
    publisher.setRigChains([chain])
    publisher.updateActiveRigs([{ id: 'A', name: 'A', active: true, config } as DmxRig])
    manager.getChainFanout().setChains([chain])
    manager.setAccessories([
      fixedAccessory({ channels: [{ channel: FAN, value: 40 }] }),
      smokeMachine({ channels: [{ channel: SMOKE, onValue: 255, offValue: 30 }] }),
    ])

    chain.sequencer.setState(
      chain.dmxLightManager.getLights(['front'], ['all']),
      { red: 255, green: 0, blue: 0, intensity: 255, opacity: 1, blendMode: 'replace' },
      0,
    )
    await run(5)
    expect([universe[FAN], universe[SMOKE]]).toEqual([40, 30])
    expect(await manager.enableConsoleMode('A')).toEqual({ success: true })
    manager.getConsoleModeController().sendConsoleDmx('A', { 1: 200, 4: 255, [UNMAPPED]: 255 })
    expect(universe[1]).toBe(200)
    expect(universe[UNMAPPED]).toBe(255)
  })

  afterEach(() => {
    publisher.shutdown()
    chain.dispose()
    nowSpy.mockRestore()
  })

  it('takes the wire dark and refuses later console frames', async () => {
    manager.handleUncaughtException(new Error('frame path threw'))
    await run(10)

    expect(manager.getLifecyclePhase()).toBe('failed')
    expect([universe[1], universe[2], universe[3], universe[4], universe[UNMAPPED]]).toEqual([
      0, 0, 0, 0, 0,
    ])

    manager.getConsoleModeController().sendConsoleDmx('A', { 1: 255, 4: 255, [UNMAPPED]: 255 })
    await run(3)

    expect(universe[1]).toBe(0)
    expect(universe[UNMAPPED]).toBe(0)
  })

  it('goes from the console frame straight to the blackout', async () => {
    const reds: number[] = []
    const send = publisherSender.send
    publisherSender.send = (wireId, buffer) => {
      reds.push(buffer[1] ?? 0)
      return send(wireId, buffer)
    }

    manager.handleUncaughtException(new Error('frame path threw'))
    await lifecycle.awaitFaultResponse()
    await new Promise<void>((resolve) => setImmediate(resolve))

    expect(reds.length).toBeGreaterThan(0)
    expect(reds.filter((red) => red !== 0)).toEqual([])
  })

  it('carries 0 on every accessory channel in every frame after the console', async () => {
    const frames: Array<[number | undefined, number | undefined]> = []
    const send = publisherSender.send
    publisherSender.send = (wireId, buffer) => {
      frames.push([buffer[FAN], buffer[SMOKE]])
      return send(wireId, buffer)
    }

    manager.handleUncaughtException(new Error('frame path threw'))
    await lifecycle.awaitFaultResponse()
    await run(10)

    expect(frames.length).toBeGreaterThan(0)
    expect(frames.filter(([fan, smoke]) => fan !== 0 || smoke !== 0)).toEqual([])
  })

  it('tells the open console page that the console has closed and points to Retry', async () => {
    manager.handleUncaughtException(new Error('frame path threw'))
    await run(10)

    expect(sendToAllWindows).toHaveBeenCalledWith(RENDERER_RECEIVE.CONSOLE_LEFT, {
      reason: expect.stringMatching(/console closed.*stopped after an error.*Retry/),
    })
  })

  it('refuses to reopen the console while the fault is held', async () => {
    manager.handleUncaughtException(new Error('frame path threw'))
    await run(10)

    const reopened = await manager.enableConsoleMode('A')
    manager.getConsoleModeController().sendConsoleDmx('A', { 1: 255, 4: 255 })
    await run(3)

    expect(reopened).toEqual({
      success: false,
      error: expect.stringMatching(/stopped after an error.*Retry/),
    })
    expect(universe[1]).toBe(0)
  })
})
