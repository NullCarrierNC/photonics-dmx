import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { withCollaboratorGetters } from './managerFacades'

jest.mock('../../utils/windowUtils', () => ({
  sendToAllWindows: jest.fn(),
}))

import { setupSimulationHandlers } from '../../ipc/simulation-handlers'
import { LIGHT } from '../../../shared/ipcChannels'
import { ChainFanout } from '../../../photonics-dmx/controllers/ChainFanout'
import { MotionCueSimulator } from '../../controllers/MotionCueSimulator'
import type { RigChain } from '../../../photonics-dmx/controllers/RigChain'
import { calledFromRenderer } from '../helpers/rendererEvent'

type Handler = (...args: unknown[]) => Promise<unknown> | unknown

describe.each([
  { listener: 'RB3E', rb3: true, yarg: false, audio: false },
  { listener: 'YARG', rb3: false, yarg: true, audio: false },
  { listener: 'Audio', rb3: false, yarg: false, audio: true },
])('simulation IPC handlers while $listener is enabled', ({ listener, rb3, yarg, audio }) => {
  const BLOCKED = { success: false, error: `Disable ${listener} before simulating cues` }
  let handlers: Map<string, Handler>
  let onBeat: jest.Mock
  let startTestEffect: jest.Mock
  let startRb3TestEffect: jest.Mock
  let setRb3SimulationLedState: jest.Mock

  beforeEach(() => {
    handlers = new Map()
    const ipc = {
      handle: jest.fn((channel: string, h: Handler) => {
        handlers.set(channel, calledFromRenderer(h))
      }),
      on: jest.fn(),
    }
    onBeat = jest.fn()
    startTestEffect = jest.fn()
    startRb3TestEffect = jest.fn()
    setRb3SimulationLedState = jest.fn()
    const fanout = new ChainFanout()
    fanout.setChains([
      {
        rigId: 'a',
        isPrimary: true,
        sequencer: { onBeat, schedulePanTiltClear: jest.fn() },
        cueHandlers: {
          yarg: null,
          rb3: null,
        },
        audioCueHandler: null,
        rb3MenuCueHandler: null,
      } as unknown as RigChain,
    ])
    const motionCueSimulator = new MotionCueSimulator({ getChainFanout: () => fanout })
    const controllerManager = withCollaboratorGetters({
      setOnConsoleEnter: jest.fn(),
      addSimulationParticipant: jest.fn(),
      addOnControllerRestart: jest.fn(),
      ensureChainsHaveHandlersForSimulation: jest.fn(),
      getChainFanout: () => fanout,
      getMotionCueSimulator: () => motionCueSimulator,
      getIsInitialized: () => true,
      getVenueFrameProcessor: () => ({ getVenuePostProcessing: () => undefined }),
      getIsRb3Enabled: () => rb3,
      getIsYargEnabled: () => yarg,
      getIsAudioEnabled: () => audio,
      startTestEffect,
      startRb3TestEffect,
      setRb3SimulationLedState,
      init: jest.fn(),
      getSenderLifecycle: () => ({
        setSenderErrorTrackingCallback: jest.fn(),
        getOutputSenderStatus: () => ({
          sacn: false,
          artnet: false,
          enttecpro: false,
          opendmx: false,
          ipc: false,
        }),
        getSendersNotReachingNetwork: () => ({}),
      }),
    })
    setupSimulationHandlers(
      ipc as never,
      controllerManager as unknown as Parameters<typeof setupSimulationHandlers>[1],
    )
  })

  it('answers the live input on the system status', async () => {
    const status = await handlers.get(LIGHT.GET_SYSTEM_STATUS)!()

    expect(status).toMatchObject({ success: true, liveInput: listener })
  })

  it('SIMULATE_BEAT/KEYFRAME/MEASURE return false and touch no chain', async () => {
    for (const channel of [LIGHT.SIMULATE_BEAT, LIGHT.SIMULATE_KEYFRAME, LIGHT.SIMULATE_MEASURE]) {
      const result = await handlers.get(channel)!({}, undefined)
      expect(result).toBe(false)
    }
    expect(onBeat).not.toHaveBeenCalled()
  })

  it('START_TEST_EFFECT returns the blocked error without starting the runner', async () => {
    const result = await handlers.get(LIGHT.START_TEST_EFFECT)!({}, { effectId: 'x' })
    expect(result).toEqual(BLOCKED)
    expect(startTestEffect).not.toHaveBeenCalled()
  })

  it('START_RB3_TEST_EFFECT returns the blocked error without starting the runner', async () => {
    const result = await handlers.get(LIGHT.START_RB3_TEST_EFFECT)!({}, { effectId: 'Strobe_Fast' })
    expect(result).toEqual(BLOCKED)
    expect(startRb3TestEffect).not.toHaveBeenCalled()
  })

  it('SET_RB3_SIM_LED_STATE returns the blocked error without setting state', async () => {
    const result = await handlers.get(LIGHT.SET_RB3_SIM_LED_STATE)!(
      {},
      { red: 1, green: 0, blue: 0, yellow: 0, fog: false },
    )
    expect(result).toEqual(BLOCKED)
    expect(setRb3SimulationLedState).not.toHaveBeenCalled()
  })

  it('SIMULATE_INSTRUMENT_NOTE returns the blocked error', async () => {
    const result = await handlers.get(LIGHT.SIMULATE_INSTRUMENT_NOTE)!(
      {},
      { instrument: 'drums', noteType: 'Kick' },
    )
    expect(result).toEqual(BLOCKED)
  })

  it('every motion-sim start handler returns the blocked error', async () => {
    for (const channel of [
      LIGHT.START_YARG_MOTION_CUE_SIMULATION,
      LIGHT.START_RB3_MOTION_CUE_SIMULATION,
      LIGHT.START_AUDIO_MOTION_CUE_SIMULATION,
    ]) {
      const result = await handlers.get(channel)!({}, { groupId: 'g', cueId: 'c' })
      expect(result).toEqual(BLOCKED)
    }
  })

  it('STOP_MOTION_CUE_SIMULATION stays available', async () => {
    const result = await handlers.get(LIGHT.STOP_MOTION_CUE_SIMULATION)!({})
    expect(result).toEqual({ success: true })
  })
})
