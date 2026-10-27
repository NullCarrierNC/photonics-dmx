import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { withCollaboratorGetters } from './managerFacades'

jest.mock('../../utils/windowUtils', () => ({
  sendToAllWindows: jest.fn(),
}))

import { setupSimulationHandlers } from '../../ipc/simulation-handlers'
import { LIGHT } from '../../../shared/ipcChannels'
import { ChainFanout } from '../../../photonics-dmx/controllers/ChainFanout'
import { MotionCueSimulator } from '../../controllers/MotionCueSimulator'
import { CueType, type CueData } from '../../../photonics-dmx/cues/types/cueTypes'
import type { RigChain } from '../../../photonics-dmx/controllers/RigChain'
import { calledFromRenderer } from '../helpers/rendererEvent'

type Handler = (...args: unknown[]) => Promise<unknown> | unknown

describe('simulated star power', () => {
  let handlers: Map<string, Handler>
  let fanout: ChainFanout
  let dispatched: Array<{ cue: CueType; frame: CueData }>
  let setStarPower: jest.Mock

  beforeEach(() => {
    handlers = new Map()
    dispatched = []
    setStarPower = jest.fn()
    const ipc = {
      handle: jest.fn((channel: string, h: Handler) =>
        handlers.set(channel, calledFromRenderer(h)),
      ),
      on: jest.fn(),
    }
    fanout = new ChainFanout()
    fanout.setChains([{ rigId: 'a', isPrimary: true } as unknown as RigChain])
    jest.spyOn(fanout, 'handleCue').mockImplementation(async (cue, frame) => {
      dispatched.push({ cue, frame })
    })
    jest.spyOn(fanout, 'stopActiveCue').mockImplementation(() => {})
    jest.spyOn(fanout, 'dropCueHandlers').mockImplementation(() => {})
    jest.spyOn(fanout, 'blackout').mockImplementation(async () => {})
    const motionCueSimulator = new MotionCueSimulator({ getChainFanout: () => fanout })
    const controllerManager = withCollaboratorGetters({
      setOnConsoleEnter: jest.fn(),
      addSimulationParticipant: jest.fn(),
      addOnControllerRestart: jest.fn(),
      getChainFanout: () => fanout,
      getMotionCueSimulator: () => motionCueSimulator,
      getIsInitialized: () => true,
      getIsRb3Enabled: () => false,
      getIsYargEnabled: () => false,
      getIsAudioEnabled: () => false,
      ensureChainsHaveHandlersForSimulation: jest.fn(),
      getVenueFrameProcessor: () => ({ getVenuePostProcessing: () => 'Default' }),
      stopTestEffect: jest.fn(async () => {}),
      setStarPower,
      init: jest.fn(),
    })
    setupSimulationHandlers(
      ipc as never,
      controllerManager as unknown as Parameters<typeof setupSimulationHandlers>[1],
    )
  })

  const starPower = (payload: unknown) => handlers.get(LIGHT.SIMULATE_STAR_POWER)!({}, payload)
  const stop = () => handlers.get(LIGHT.STOP_TEST_EFFECT)!({})
  const starPowerFrames = () =>
    dispatched.filter((call) => call.cue === CueType.StarPower).map((call) => call.frame)
  const activePlayers = (frame: CueData) =>
    (frame.playerStarPower ?? []).map((player) => player.isActive)

  it("dispatches star power while a player's is on and once more on the switch that ends the last", async () => {
    await starPower({ player: 1, active: true })
    await starPower({ player: 2, active: true })
    await starPower({ player: 1, active: false })
    await starPower({ player: 2, active: false })
    await starPower({ player: 2, active: false })

    expect(starPowerFrames().map(activePlayers)).toEqual([
      [true, false, false, false],
      [true, true, false, false],
      [false, true, false, false],
      [false, false, false, false],
    ])
    expect(starPowerFrames().map((frame) => frame.starPowerActiveCount)).toEqual([1, 2, 1, 0])
  })

  it('runs the test cue with the star power frame before star power, and tells the test effect', async () => {
    const result = await starPower({
      player: 4,
      active: true,
      effectId: CueType.Chorus,
      cueGroup: 'yarg-stagekit',
    })

    expect(result).toEqual({ success: true })
    expect(dispatched.map((call) => call.cue)).toEqual([CueType.Chorus, CueType.StarPower])
    expect(activePlayers(dispatched[0].frame)).toEqual([false, false, false, true])
    expect(setStarPower).toHaveBeenLastCalledWith([false, false, false, true])
  })

  it('dispatches a star power test cue once', async () => {
    await starPower({
      player: 1,
      active: true,
      effectId: CueType.StarPower,
      cueGroup: 'yarg-stagekit',
    })

    expect(dispatched.map((call) => call.cue)).toEqual([CueType.StarPower])
  })

  it("switches every player's star power off on Stop Test Cue", async () => {
    await starPower({ player: 1, active: true })

    await stop()
    await starPower({ player: 2, active: true })

    expect(fanout.stopActiveCue).toHaveBeenCalledWith('yarg')
    expect(starPowerFrames().map(activePlayers).at(-1)).toEqual([false, true, false, false])
  })

  it.each([
    ['an unknown player', { player: 5, active: true }],
    ['a missing active flag', { player: 1 }],
    ['an unknown cue', { player: 1, active: true, effectId: 'not-a-cue' }],
    ['a payload that is not an object', 'on'],
  ])('refuses %s without dispatching', async (_case, payload) => {
    const result = await starPower(payload)

    expect(result).toMatchObject({ success: false })
    expect(dispatched).toEqual([])
    expect(setStarPower).not.toHaveBeenCalled()
  })
})
