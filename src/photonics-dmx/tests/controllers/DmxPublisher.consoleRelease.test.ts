import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { performance } from 'perf_hooks'
import { DmxPublisher } from '../../controllers/DmxPublisher'
import { OutputFaultHold } from '../../controllers/OutputFaultHold'
import { fakeSenderManager } from '../helpers/fakeSenderManager'
import { MasterOutputState } from '../../controllers/MasterOutputState'
import { StrobeStateManager } from '../../controllers/StrobeStateManager'
import { Sequencer } from '../../controllers/sequencer/Sequencer'
import { LightTransitionController } from '../../controllers/sequencer/LightTransitionController'
import { LightStateManager } from '../../controllers/sequencer/LightStateManager'
import { DmxLightManager } from '../../controllers/DmxLightManager'
import type { DmxRig } from '../../types'
import { ManualTestClock } from '../helpers/sequencerHarness'
import { createMockLightingConfig, rgbLight } from '../helpers/testFixtures'
import { OutputPacing } from '../../controllers/outputPacing'

const UNMAPPED = 100

describe('console channels on a retaining wire sender', () => {
  let clock: ManualTestClock
  let sequencer: Sequencer
  let publisher: DmxPublisher
  let master: MasterOutputState
  let universe: Record<number, number>
  let nowSpy: jest.SpiedFunction<typeof performance.now>

  const tick = async (frames: number): Promise<void> => {
    for (let i = 0; i < frames; i++) {
      clock.tick(10)
      await Promise.resolve()
      await Promise.resolve()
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
    const lightManager = new DmxLightManager(config)
    const lightStateManager = new LightStateManager()
    sequencer = new Sequencer(
      new LightTransitionController(lightStateManager),
      clock,
      '',
      new OutputPacing(),
    )
    universe = {}
    const sender = fakeSenderManager({
      getEnabledWireSenders: () => ['artnet'],
      send: (_wireId, buffer) => {
        for (const [channel, value] of Object.entries(buffer)) universe[Number(channel)] = value
        return Promise.resolve(true)
      },
    })
    master = new MasterOutputState()
    publisher = new DmxPublisher(sender, null, new StrobeStateManager(), {
      outputPacing: new OutputPacing(),
      faultHold: new OutputFaultHold(),
      masterOutput: master,
    })
    publisher.setRigChains([{ rigId: 'A', lightStateManager }])
    publisher.updateActiveRigs([{ id: 'A', name: 'A', active: true, config } as DmxRig])

    sequencer.setState(
      lightManager.getLights(['front'], ['all']),
      { red: 255, green: 0, blue: 0, intensity: 255, opacity: 1, blendMode: 'replace' },
      0,
    )
    await tick(5)
    publisher.setManualBuffer(
      { 1: 200, 2: 200, 3: 200, 4: 255, [UNMAPPED]: 255 },
      { outputs: undefined },
    )
    expect(universe[UNMAPPED]).toBe(255)
  })

  afterEach(() => {
    publisher.shutdown()
    sequencer.shutdown()
    nowSpy.mockRestore()
  })

  it('zeroes a channel no fixture maps on the first cue frame after the console', async () => {
    publisher.clearManualBuffer()
    await tick(1)
    expect(universe[UNMAPPED]).toBe(0)
  })

  it('leaves that channel dark under the master blackout', async () => {
    publisher.clearManualBuffer()
    master.setBlackout(true)
    await tick(5)
    expect(universe[UNMAPPED]).toBe(0)
  })
})

describe('console frames on a retaining wire sender', () => {
  let universe: Record<number, number>
  let publisher: DmxPublisher
  let faultHold: OutputFaultHold

  beforeEach(() => {
    faultHold = new OutputFaultHold()
    universe = {}
    const sender = fakeSenderManager({
      getEnabledWireSenders: () => ['artnet'],
      send: (_wireId, buffer) => {
        for (const [channel, value] of Object.entries(buffer)) universe[Number(channel)] = value
        return Promise.resolve(true)
      },
    })
    publisher = new DmxPublisher(sender, null, new StrobeStateManager(), {
      outputPacing: new OutputPacing(),
      faultHold,
    })
  })

  afterEach(() => {
    publisher.shutdown()
  })

  it('sends no console frame while a fault holds the output', () => {
    faultHold.setHeld(true)

    publisher.setManualBuffer({ 1: 255 }, { outputs: undefined })

    expect(universe[1] ?? 0).toBe(0)
  })

  it('zeroes a channel the next console frame leaves out', () => {
    publisher.setManualBuffer({ 2: 255 }, { outputs: undefined })
    publisher.setManualBuffer({ 3: 255 }, { outputs: undefined })

    expect([universe[2], universe[3]]).toEqual([0, 255])
  })

  it('zeroes the cue channels the first console frame leaves out', () => {
    const config = createMockLightingConfig({
      frontLights: [
        rgbLight({ id: 'a', channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 } }),
      ],
    })
    publisher.updateActiveRigs([{ id: 'A', name: 'A', active: true, config }])
    publisher.publish(
      new Map([
        [
          'a',
          { red: 255, green: 255, blue: 255, intensity: 255, opacity: 1, blendMode: 'replace' },
        ],
      ]),
    )
    expect(universe[2]).toBe(255)

    publisher.setManualBuffer({ 1: 255 }, { outputs: undefined })

    expect([universe[1], universe[2], universe[3], universe[4]]).toEqual([255, 0, 0, 0])
  })
})
