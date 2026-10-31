import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'

jest.mock('../../utils/windowUtils', () => ({
  sendToAllWindows: jest.fn(),
  hasBrowserWindows: () => false,
  mainRuntimeBroadcaster: { emit: jest.fn() },
}))

import type { ControllerLifecycle } from '../../controllers/ControllerLifecycle'
import { MotionCueSimulator } from '../../controllers/MotionCueSimulator'
import { TestEffectRunner } from '../../controllers/TestEffectRunner'
import { setupSimulationHandlers } from '../../ipc/simulation-handlers'
import { LIGHT } from '../../../shared/ipcChannels'
import { lifecycleBlockedOn, listenerStub, stubbedManager } from '../controllers/lifecycleStub'
import { fakeIpcMain, oneChain, simulationHost } from '../helpers/simulationHost'

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const UNAVAILABLE =
  'The lighting controllers are restarting or shutting down. Try again in a moment.'

describe('a test effect asked for while an input comes up', () => {
  let runner: TestEffectRunner

  afterEach(async () => {
    await runner.stopTestEffect()
  })

  /** A manager over stub listeners whose enable flags follow `live`, driving a real runner. */
  function managerWithRunner(init?: (lifecycle: ControllerLifecycle) => Promise<void>) {
    const listeners = listenerStub()
    const live = { yarg: false, rb3: false, audio: false }
    listeners.yargRb3.getIsYargEnabled.mockImplementation(() => live.yarg)
    listeners.yargRb3.getIsRb3Enabled.mockImplementation(() => live.rb3)
    listeners.audio.getIsAudioEnabled.mockImplementation(() => live.audio)
    listeners.yargRb3.disableYarg.mockImplementation(async () => {
      live.yarg = false
    })

    const dispatched = { count: 0 }
    const fanout = oneChain({ beats: 0 })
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
    const { manager } = stubbedManager({
      listeners,
      testEffectRunner: runner,
      motionCueSimulator: new MotionCueSimulator({ getChainFanout: () => fanout }),
      ownConsoleMode: true,
      init,
    })
    const { ipcMain, invoke } = fakeIpcMain()
    setupSimulationHandlers(ipcMain, manager)
    const startTestEffect = (): Promise<unknown> =>
      invoke(LIGHT.START_TEST_EFFECT, { effectId: 'Chorus', venueSize: 'Large' })
    return { manager, listeners, live, dispatched, startTestEffect }
  }

  it.each([
    { input: 'YARG', enable: 'enableYarg', flag: 'yarg' },
    { input: 'RB3E', enable: 'enableRb3', flag: 'rb3' },
    { input: 'Audio', enable: 'enableAudio', flag: 'audio' },
  ] as const)(
    'is refused and dispatches nothing once $input is live',
    async ({ input, enable, flag }) => {
      const { manager, listeners, live, dispatched, startTestEffect } = managerWithRunner()
      let bindStarted!: () => void
      const binding = new Promise<void>((resolve) => {
        bindStarted = resolve
      })
      let finishBind!: () => void
      const listenerEnable =
        enable === 'enableAudio' ? listeners.audio.enableAudio : listeners.yargRb3[enable]
      listenerEnable.mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            bindStarted()
            finishBind = () => {
              live[flag] = true
              resolve()
            }
          }),
      )

      const enabling = manager[enable]()
      await binding
      const answer = startTestEffect()
      finishBind()
      await enabling

      expect(await answer).toEqual({
        success: false,
        error: `Disable ${input} before simulating cues`,
      })
      await sleep(100)
      expect(dispatched.count).toBe(0)
    },
  )

  it('is refused during a restart and dispatches nothing once YARG is back', async () => {
    // The reinit reads the bundled node data from disk, which a held promise stands in for.
    let reinitStarted!: () => void
    const reinitStarting = new Promise<void>((resolve) => {
      reinitStarted = resolve
    })
    let finishReinit!: () => void
    const reinitHeld = new Promise<void>((resolve) => {
      finishReinit = resolve
    })
    const { manager, live, listeners, dispatched, startTestEffect } = managerWithRunner(
      async (lifecycle) => {
        reinitStarted()
        await reinitHeld
        lifecycle.setPhase('running')
      },
    )
    live.yarg = true
    listeners.yargRb3.enableYarg.mockImplementation(async () => {
      live.yarg = true
    })

    const restart = manager.restartControllers()
    await reinitStarting
    expect(manager.getLifecyclePhase()).toBe('restarting')
    const answer = await startTestEffect()
    finishReinit()
    await restart

    expect(answer).toEqual({ success: false, error: UNAVAILABLE })
    expect(manager.getIsYargEnabled()).toBe(true)
    await sleep(100)
    expect(dispatched.count).toBe(0)
  })
})

describe('simulation requests that arrive while an input enable holds the lifecycle queue', () => {
  const BLOCKED = { success: false, error: 'Disable YARG before simulating cues' }
  let invoke: ReturnType<typeof fakeIpcMain>['invoke']
  let releaseEnable: () => void
  let live: boolean
  let reached: number
  let counts: { beats: number }

  beforeEach(() => {
    live = false
    reached = 0
    counts = { beats: 0 }
    const enable = new Promise<void>((resolve) => {
      releaseEnable = () => {
        live = true
        resolve()
      }
    })
    const lifecycle = lifecycleBlockedOn(enable)
    const fanout = oneChain(counts)
    const reach = (): void => {
      reached++
    }
    const ipc = fakeIpcMain()
    invoke = ipc.invoke
    setupSimulationHandlers(
      ipc.ipcMain,
      simulationHost({
        runSimulation: (request) => lifecycle.runQueuedChange('Simulation', request),
        getIsYargEnabled: () => live,
        getChainFanout: () => fanout,
        getMotionCueSimulator: () => new MotionCueSimulator({ getChainFanout: () => fanout }),
        ensureChainsHaveHandlersForSimulation: reach,
        getVenueFrameProcessor: () => ({
          getVenuePostProcessing: () => 'Default',
          setVenuePostProcessing: reach,
        }),
        getTestEffectRunner: () => ({
          startTestEffect: reach,
          setRb3LedState: reach,
          setStarPower: reach,
        }),
      }),
    )
  })

  it.each([
    [LIGHT.START_TEST_EFFECT, { effectId: 'Chorus' }, BLOCKED],
    [LIGHT.START_RB3_TEST_EFFECT, { effectId: 'Strobe_Fast' }, BLOCKED],
    [LIGHT.SET_RB3_SIM_LED_STATE, { red: 1 }, BLOCKED],
    [LIGHT.SIMULATE_BEAT, undefined, false],
    [LIGHT.SIMULATE_KEYFRAME, undefined, false],
    [LIGHT.SIMULATE_MEASURE, undefined, false],
    [LIGHT.SIMULATE_POST_PROCESSING, { state: 'Default' }, false],
    [LIGHT.SIMULATE_INSTRUMENT_NOTE, { instrument: 'drums', noteType: 'Kick' }, BLOCKED],
    [LIGHT.START_YARG_MOTION_CUE_SIMULATION, { groupId: 'g', cueId: 'c' }, BLOCKED],
    [LIGHT.START_RB3_MOTION_CUE_SIMULATION, { groupId: 'g', cueId: 'c' }, BLOCKED],
    [LIGHT.START_AUDIO_MOTION_CUE_SIMULATION, { groupId: 'g', cueId: 'c' }, BLOCKED],
  ])('%s waits its turn and is refused once the input is live', async (channel, data, refused) => {
    const answer = invoke(channel, data)
    releaseEnable()

    expect(await answer).toEqual(refused)
    expect(reached).toBe(0)
    expect(counts.beats).toBe(0)
  })
})
