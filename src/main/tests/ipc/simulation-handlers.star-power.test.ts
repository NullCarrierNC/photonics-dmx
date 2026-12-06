import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import * as path from 'path'

jest.mock('../../utils/windowUtils', () => ({
  sendToAllWindows: jest.fn(),
  hasBrowserWindows: () => false,
  mainRuntimeBroadcaster: { emit: jest.fn(), wants: () => false },
}))

import { ChainFanout } from '../../../photonics-dmx/controllers/ChainFanout'
import { RigChain } from '../../../photonics-dmx/controllers/RigChain'
import { OutputPacing } from '../../../photonics-dmx/controllers/outputPacing'
import { NodeCueLoader } from '../../../photonics-dmx/cues/node/loader/NodeCueLoader'
import { EffectLoader } from '../../../photonics-dmx/cues/node/loader/EffectLoader'
import { getCueRegistry } from '../../../photonics-dmx/cues/registries/cueRegistries'
import { AudioCueRegistry } from '../../../photonics-dmx/cues/registries/AudioCueRegistry'
import { noopRuntimeBroadcaster } from '../../../photonics-dmx/runtime/broadcaster'
import { VirtualTime } from '../../../photonics-dmx/sim/VirtualTime'
import { buildSimRig } from '../../../photonics-dmx/sim/simRig'
import { shippedLibraries } from '../../../photonics-dmx/tests/helpers/shippedLibraries'
import { buildDomainChainHandlers } from '../../controllers/cueRuntimeDomains'
import { MotionCueSimulator } from '../../controllers/MotionCueSimulator'
import { TestEffectRunner } from '../../controllers/TestEffectRunner'
import { setupSimulationHandlers } from '../../ipc/simulation-handlers'
import { LIGHT } from '../../../shared/ipcChannels'
import { fakeIpcMain, simulationHost } from '../helpers/simulationHost'

const DEFAULTS = path.resolve(__dirname, '../../../../resources/defaults')
const STAGEKIT = 'yarg-stagekit'
const CONTEXT = { cueGroup: STAGEKIT, venueSize: 'Large', bpm: 120 }

let vt: VirtualTime

beforeEach(async () => {
  vt = new VirtualTime({ frameStepMs: 10 })
  vt.install()
  getCueRegistry('yarg').reset()
  const loader = new NodeCueLoader({
    shipped: shippedLibraries(),
    baseDir: DEFAULTS,
    registries: {
      yarg: getCueRegistry('yarg'),
      rb3: getCueRegistry('rb3'),
      audio: AudioCueRegistry.getInstance(),
    },
    effectLoader: new EffectLoader({ baseDir: DEFAULTS, shipped: shippedLibraries() }),
    runtimeBroadcaster: noopRuntimeBroadcaster(),
  })
  await loader.loadAll()
})

afterEach(() => {
  vt.dispose()
  getCueRegistry('yarg').reset()
  getCueRegistry('rb3').reset()
  AudioCueRegistry.getInstance().reset()
})

/**
 * One four-front, four-back rig on the shipped cues, with the simulation handlers and the YARG test
 * effect runner over it.
 */
function simulatedRig() {
  const chain = new RigChain({
    outputPacing: new OutputPacing(),
    rigId: 'a',
    config: buildSimRig(4, 4, 0),
    clock: vt,
    isPrimary: true,
  })
  const fanout = new ChainFanout()
  fanout.setChains([chain])
  const ensureHandlers = (): void => {
    buildDomainChainHandlers('yarg', [chain], {
      getMotionEnabled: () => false,
      getMotionCueMinimumHoldMs: () => 0,
      getMotionCueProbabilityPercent: () => 0,
      getActiveMotionCueRef: () => null,
      runtimeBroadcaster: noopRuntimeBroadcaster(),
      strobeState: fanout.strobeState,
      starPowerShows: fanout.starPowerShows,
      lookHeld: fanout.lookHeld,
      replaceExisting: false,
    })
  }
  const runner = new TestEffectRunner(
    { getChainFanout: () => fanout, ensureInitialized: async () => {} },
    {
      ensureHandlers,
      dispatch: (cue, data) => void fanout.handleCue(cue, data),
      stopActiveCue: () => fanout.stopActiveCue(),
      releaseLookHold: () => fanout.releaseLookHold(),
    },
  )
  const songEvents = jest.spyOn(chain.sequencer, 'handleSongEvent')
  const { ipcMain, invoke } = fakeIpcMain()
  setupSimulationHandlers(
    ipcMain,
    simulationHost({
      getMotionCueSimulator: () => new MotionCueSimulator({ getChainFanout: () => fanout }),
      getChainFanout: () => fanout,
      ensureChainsHaveHandlersForSimulation: ensureHandlers,
      stopTestEffect: () => runner.stopTestEffect(),
      getTestEffectRunner: () => runner,
    }),
  )
  const front = chain.dmxLightManager.getLights(['front'], ['all'])
  /** What front light `index` shows, as its lowest and highest colour channel. */
  const shows = (index: number) => {
    const state = chain.lightStateManager.getLightState(front[index].id)
    const channels = state ? [state.red, state.green, state.blue] : [0, 0, 0]
    return { min: Math.min(...channels), max: Math.max(...channels) }
  }
  return {
    invoke,
    starPower: (player: number, active: boolean) =>
      invoke(LIGHT.SIMULATE_STAR_POWER, { ...CONTEXT, player, active }),
    startTestCue: (effectId: string) => invoke(LIGHT.START_TEST_EFFECT, { ...CONTEXT, effectId }),
    stopTestCue: () => invoke(LIGHT.STOP_TEST_EFFECT),
    starPowerEvents: () =>
      songEvents.mock.calls.map(([event]) => event).filter((e) => e.startsWith('star-power')),
    shows,
    dispose: () => {
      runner.cancel()
      chain.dispose()
    },
  }
}

describe('simulated star power', () => {
  it("gives a player's on event a frame after the switch and lights that player's quarter", async () => {
    const rig = simulatedRig()

    expect(await rig.starPower(1, true)).toEqual({ success: true })
    await vt.advance(16)
    expect(rig.starPowerEvents()).toEqual(['star-power-1-on'])

    await vt.advance(100)
    expect(rig.shows(0).min).toBeGreaterThan(200)
    expect(rig.shows(1).max).toBe(0)
    rig.dispose()
  })

  it("gives a player's off event on the switch and fades that player's quarter out", async () => {
    const rig = simulatedRig()
    await rig.starPower(1, true)
    await vt.advance(500)

    await rig.starPower(1, false)
    expect(rig.starPowerEvents()).toEqual(['star-power-1-on', 'star-power-1-off'])

    await vt.advance(3000)
    expect(rig.shows(0).max).toBe(0)
    rig.dispose()
  })

  it("lights a player's quarter over a running test cue's look", async () => {
    const rig = simulatedRig()
    expect(await rig.startTestCue('Intro')).toEqual({ success: true })
    await vt.advance(300)
    expect(rig.shows(1).max).toBeGreaterThan(0)

    await rig.starPower(1, true)
    await vt.advance(116)

    expect(rig.starPowerEvents()).toEqual(['star-power-1-on'])
    expect(rig.shows(0).min).toBeGreaterThan(200)
    expect(rig.shows(1).min).toBeLessThan(200)
    rig.dispose()
  })

  it("switches every player's star power off on Stop Test Cue", async () => {
    const rig = simulatedRig()
    await rig.starPower(1, true)
    await vt.advance(500)

    expect(await rig.stopTestCue()).toBe(true)
    await vt.advance(500)
    expect(rig.shows(0).max).toBe(0)

    await rig.starPower(2, true)
    await vt.advance(116)
    expect(rig.starPowerEvents()).toEqual(['star-power-1-on', 'star-power-2-on'])
    expect(rig.shows(0).max).toBe(0)
    expect(rig.shows(1).min).toBeGreaterThan(200)
    rig.dispose()
  })

  it.each([
    ['an unknown player', { player: 5, active: true }],
    ['a missing active flag', { player: 1 }],
    ['an unknown cue', { player: 1, active: true, effectId: 'not-a-cue' }],
    ['a payload that is not an object', 'on'],
  ])('refuses %s and leaves the rig dark', async (_case, payload) => {
    const rig = simulatedRig()

    expect(await rig.invoke(LIGHT.SIMULATE_STAR_POWER, payload)).toMatchObject({ success: false })
    await vt.advance(116)

    expect(rig.starPowerEvents()).toEqual([])
    expect(rig.shows(0).max).toBe(0)
    rig.dispose()
  })
})
