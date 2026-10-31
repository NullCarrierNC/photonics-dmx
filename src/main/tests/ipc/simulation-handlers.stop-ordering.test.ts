import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'

jest.mock('../../utils/windowUtils', () => ({
  sendToAllWindows: jest.fn(),
  hasBrowserWindows: () => false,
  mainRuntimeBroadcaster: { emit: jest.fn() },
}))

import { MotionCueSimulator } from '../../controllers/MotionCueSimulator'
import { TestEffectRunner } from '../../controllers/TestEffectRunner'
import { setupSimulationHandlers } from '../../ipc/simulation-handlers'
import { LIGHT } from '../../../shared/ipcChannels'
import { CueRegistry } from '../../../photonics-dmx/cues/registries/CueRegistry'
import { getCueRegistry } from '../../../photonics-dmx/cues/registries/cueRegistries'
import { AudioCueRegistry } from '../../../photonics-dmx/cues/registries/AudioCueRegistry'
import { CueStyle, type INetCue } from '../../../photonics-dmx/cues/interfaces/INetCue'
import { lifecycleBlockedOn, listenerStub, stubbedManager } from '../controllers/lifecycleStub'
import { fakeIpcMain, oneChain, simulationHost } from '../helpers/simulationHost'

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const STOPPED = { success: false, error: 'The simulation was stopped before it started.' }
const GROUP = 'stop-ordering-group'
const MOTION = { groupId: GROUP, cueId: 'm1' }

/** Registers a motion group in every motion registry, its one cue reporting runs to `execute`. */
function registerMotionGroup(execute: () => void): void {
  const netCue: INetCue = {
    id: 'm1',
    cueId: 'm1',
    style: CueStyle.Primary,
    execute,
    retire: () => {},
  }
  for (const registry of [CueRegistry.getInstance(), getCueRegistry('rb3')]) {
    registry.reset()
    registry.registerGroup({
      id: GROUP,
      name: 'stop ordering',
      cues: new Map(),
      motionCues: new Map([['m1', netCue]]),
    })
  }
  const audio = AudioCueRegistry.getInstance()
  audio.reset()
  audio.registerGroup({
    id: GROUP,
    name: 'stop ordering',
    description: '',
    cues: new Map(),
    motionCues: new Map([
      ['m1', { id: 'm1', cueType: 'm1', name: 'm1', description: '', execute }],
    ]),
  })
}

afterEach(() => {
  CueRegistry.getInstance().reset()
  getCueRegistry('rb3').reset()
  AudioCueRegistry.getInstance().reset()
})

describe('a stop that arrives while its start waits on the lifecycle queue', () => {
  let runner: TestEffectRunner

  afterEach(async () => {
    await runner.stopTestEffect()
  })

  /** A manager with a real runner and motion simulator on one chain, its queue held by an op. */
  function heldManager() {
    const fanout = oneChain()
    const dispatched = { count: 0 }
    runner = new TestEffectRunner(
      { getChainFanout: () => fanout, ensureInitialized: async () => {} },
      {
        ensureHandlers: () => {},
        dispatch: () => {
          dispatched.count++
        },
        stopActiveCue: () => {},
        releaseLookHold: () => {},
      },
    )
    const sim = new MotionCueSimulator({ getChainFanout: () => fanout })
    const { manager } = stubbedManager({
      listeners: listenerStub(),
      testEffectRunner: runner,
      motionCueSimulator: sim,
      ownConsoleMode: true,
    })
    manager.getChainFanout().setChains(fanout.getChains())
    const { ipcMain, invoke } = fakeIpcMain()
    setupSimulationHandlers(ipcMain, manager)
    let release!: () => void
    const barrier = new Promise<void>((resolve) => {
      release = resolve
    })
    const held = manager.runSenderOp(() => barrier)
    return { invoke, dispatched, sim, release, held }
  }

  it('keeps the test effect from starting', async () => {
    const { invoke, dispatched, release, held } = heldManager()

    const start = invoke(LIGHT.START_TEST_EFFECT, { effectId: 'Chorus', venueSize: 'Large' })
    expect(await invoke(LIGHT.STOP_TEST_EFFECT)).toBe(true)
    release()
    await held

    const answer = await start
    await sleep(120)
    expect(dispatched.count).toBe(0)
    expect(answer).toEqual(STOPPED)
  })

  it('keeps the motion simulation from starting', async () => {
    const execute = jest.fn()
    registerMotionGroup(execute)
    const { invoke, sim, release, held } = heldManager()

    const start = invoke(LIGHT.START_YARG_MOTION_CUE_SIMULATION, MOTION)
    expect(await invoke(LIGHT.STOP_MOTION_CUE_SIMULATION)).toEqual({ success: true })
    release()
    await held

    const answer = await start
    expect(sim.hasNetCueActive('yarg')).toBe(false)
    expect(execute).not.toHaveBeenCalled()
    expect(answer).toEqual(STOPPED)
  })

  it('leaves a queued start of the other simulation to run', async () => {
    const execute = jest.fn()
    registerMotionGroup(execute)
    const { invoke, sim, release, held } = heldManager()

    const start = invoke(LIGHT.START_YARG_MOTION_CUE_SIMULATION, MOTION)
    await invoke(LIGHT.STOP_TEST_EFFECT)
    release()
    await held

    expect(await start).toEqual({ success: true })
    expect(sim.hasNetCueActive('yarg')).toBe(true)
  })
})

/** Each start channel, with the stop that ends what it starts. */
const STARTS = [
  { channel: LIGHT.START_TEST_EFFECT, data: { effectId: 'Chorus' }, stop: LIGHT.STOP_TEST_EFFECT },
  {
    channel: LIGHT.START_RB3_TEST_EFFECT,
    data: { effectId: 'Strobe_Fast' },
    stop: LIGHT.STOP_TEST_EFFECT,
  },
  {
    channel: LIGHT.START_YARG_MOTION_CUE_SIMULATION,
    data: MOTION,
    stop: LIGHT.STOP_MOTION_CUE_SIMULATION,
  },
  {
    channel: LIGHT.START_RB3_MOTION_CUE_SIMULATION,
    data: MOTION,
    stop: LIGHT.STOP_MOTION_CUE_SIMULATION,
  },
  {
    channel: LIGHT.START_AUDIO_MOTION_CUE_SIMULATION,
    data: MOTION,
    stop: LIGHT.STOP_MOTION_CUE_SIMULATION,
  },
]

describe('a start that its stop overtakes', () => {
  let execute: jest.Mock
  let starts: jest.Mock

  beforeEach(() => {
    execute = jest.fn()
    starts = jest.fn()
    registerMotionGroup(execute)
  })

  /** Handlers over a host whose queue waits on `queue` and whose graph comes up on `init`. */
  function handlers(queue: Promise<void>, init?: Promise<void>) {
    const lifecycle = lifecycleBlockedOn(queue)
    const fanout = oneChain()
    let initialized = init === undefined
    const ipc = fakeIpcMain()
    setupSimulationHandlers(
      ipc.ipcMain,
      simulationHost({
        runSimulation: (request) => lifecycle.runQueuedChange('Simulation', request),
        getIsInitialized: () => initialized,
        init: async () => {
          await init
          initialized = true
        },
        getChainFanout: () => fanout,
        getMotionCueSimulator: () => new MotionCueSimulator({ getChainFanout: () => fanout }),
        getTestEffectRunner: () => ({
          startTestEffect: starts,
          setRb3LedState: () => {},
          setStarPower: () => {},
        }),
      }),
    )
    return ipc.invoke
  }

  it.each(STARTS)(
    '$channel abandons once $stop arrives while it waits its turn',
    async ({ channel, data, stop }) => {
      let release!: () => void
      const invoke = handlers(
        new Promise<void>((resolve) => {
          release = resolve
        }),
      )

      const answer = invoke(channel, data)
      await invoke(stop)
      release()

      expect(await answer).toEqual(STOPPED)
      expect(starts).not.toHaveBeenCalled()
      expect(execute).not.toHaveBeenCalled()
    },
  )

  it.each(STARTS)(
    '$channel abandons once $stop arrives while its turn brings the graph up',
    async ({ channel, data, stop }) => {
      let finishInit!: () => void
      const invoke = handlers(
        Promise.resolve(),
        new Promise<void>((resolve) => {
          finishInit = resolve
        }),
      )

      const answer = invoke(channel, data)
      await sleep(0)
      await invoke(stop)
      finishInit()

      expect(await answer).toEqual(STOPPED)
      expect(starts).not.toHaveBeenCalled()
      expect(execute).not.toHaveBeenCalled()
    },
  )
})
