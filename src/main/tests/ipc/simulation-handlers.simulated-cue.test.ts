import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import * as path from 'path'

jest.mock('../../utils/windowUtils', () => ({
  sendToAllWindows: jest.fn(),
  hasBrowserWindows: () => false,
  mainRuntimeBroadcaster: { emit: jest.fn(), wants: () => false },
}))

import { ChainFanout } from '../../../photonics-dmx/controllers/ChainFanout'
import { RigChain } from '../../../photonics-dmx/controllers/RigChain'
import { NodeCueLoader } from '../../../photonics-dmx/cues/node/loader/NodeCueLoader'
import { EffectLoader } from '../../../photonics-dmx/cues/node/loader/EffectLoader'
import { getCueRegistry } from '../../../photonics-dmx/cues/registries/cueRegistries'
import { AudioCueRegistry } from '../../../photonics-dmx/cues/registries/AudioCueRegistry'
import { noopRuntimeBroadcaster } from '../../../photonics-dmx/runtime/broadcaster'
import { VirtualTime } from '../../../photonics-dmx/sim/VirtualTime'
import { buildSimRig } from '../../../photonics-dmx/sim/simRig'
import { buildDomainChainHandlers } from '../../controllers/cueRuntimeDomains'
import { MotionCueSimulator } from '../../controllers/MotionCueSimulator'
import { SimulationParticipants } from '../../controllers/SimulationParticipants'
import { TestEffectRunner } from '../../controllers/TestEffectRunner'
import { setupSimulationHandlers } from '../../ipc/simulation-handlers'
import { LIGHT } from '../../../shared/ipcChannels'
import { fakeIpcMain, simulationHost } from '../helpers/simulationHost'
import { lifecycleBlockedOn } from '../controllers/lifecycleStub'
import { shippedLibraries } from '../../../photonics-dmx/tests/helpers/shippedLibraries'
import { OutputPacing } from '../../../photonics-dmx/controllers/outputPacing'

const DEFAULTS = path.resolve(__dirname, '../../../../resources/defaults')
const STAGEKIT = 'yarg-stagekit'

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
 * Two rig chains on the shipped cues with the simulation handlers over them. The participants are
 * the manager's: the test effect, and whatever the handlers add. With `queue`, every simulation
 * request waits for it on the lifecycle queue. `restart` runs the restart teardown callbacks.
 */
function simulatedRig(queue?: Promise<void>) {
  const chains = [
    new RigChain({
      outputPacing: new OutputPacing(),
      rigId: 'a',
      config: buildSimRig(4, 4, 0),
      clock: vt,
      isPrimary: true,
    }),
    new RigChain({
      outputPacing: new OutputPacing(),
      rigId: 'b',
      config: buildSimRig(4, 4, 0),
      clock: vt,
      isPrimary: false,
    }),
  ]
  const fanout = new ChainFanout()
  fanout.setChains(chains)
  const ensureHandlers = (): void => {
    buildDomainChainHandlers('yarg', chains, {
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
  const participants = new SimulationParticipants()
  participants.add({ name: 'test effect', stop: () => runner.stopTestEffect() })
  const lifecycle = queue ? lifecycleBlockedOn(queue) : null
  const onRestart: Array<() => void> = []
  const { ipcMain, invoke } = fakeIpcMain()
  setupSimulationHandlers(
    ipcMain,
    simulationHost({
      getMotionCueSimulator: () => new MotionCueSimulator({ getChainFanout: () => fanout }),
      getChainFanout: () => fanout,
      ensureChainsHaveHandlersForSimulation: ensureHandlers,
      stopTestEffect: () => runner.stopTestEffect(),
      addSimulationParticipant: (participant) => participants.add(participant),
      preemptSimulation: () => participants.stopAll(),
      addOnControllerRestart: (callback) => {
        onRestart.push(callback)
        return () => {}
      },
      ...(lifecycle && {
        runSimulation: (request) => lifecycle.runQueuedChange('Simulation', request),
      }),
    }),
  )
  const restart = (): void => onRestart.forEach((callback) => callback())

  /** How many fixtures across both rigs show any colour. */
  const lit = (): number => {
    let count = 0
    for (const chain of chains) {
      for (const light of chain.dmxLightManager.getLights(['front', 'back'], ['all'])) {
        const state = chain.lightStateManager.getLightState(light.id)
        if (!state || (state.intensity ?? 255) === 0) continue
        if (state.red > 0 || state.green > 0 || state.blue > 0) count++
      }
    }
    return count
  }
  const handlersAttached = (): number => chains.filter((c) => c.cueHandlers.yarg !== null).length
  const dispose = (): void => chains.forEach((chain) => chain.dispose())
  return { invoke, participants, fanout, restart, lit, handlersAttached, dispose }
}

const BEAT = { effectId: 'Chorus', cueGroup: STAGEKIT, venueSize: 'Large', bpm: 120 }

describe('a cue the simulate buttons dispatch', () => {
  it('ends dark with its handlers dropped when Stop Test Cue arrives', async () => {
    const rig = simulatedRig()
    expect(await rig.invoke(LIGHT.SIMULATE_BEAT, BEAT)).toBe(true)
    await vt.advance(500)
    expect(rig.lit()).toBeGreaterThan(0)

    expect(await rig.invoke(LIGHT.STOP_TEST_EFFECT)).toBe(true)
    await vt.advance(500)

    expect(rig.lit()).toBe(0)
    expect(rig.handlersAttached()).toBe(0)
    rig.dispose()
  })

  it.each([
    ['beat', LIGHT.SIMULATE_BEAT],
    ['keyframe', LIGHT.SIMULATE_KEYFRAME],
    ['measure', LIGHT.SIMULATE_MEASURE],
  ])('ends dark with its handlers dropped when an input preempts a %s', async (_what, channel) => {
    const rig = simulatedRig()
    expect(await rig.invoke(channel, { ...BEAT, effectId: 'Default' })).toBe(true)
    await vt.advance(500)
    expect(rig.lit()).toBeGreaterThan(0)

    await rig.participants.stopAll()
    await vt.advance(500)

    expect(rig.lit()).toBe(0)
    expect(rig.handlersAttached()).toBe(0)
    rig.dispose()
  })

  it('ends dark with its handlers dropped when an input preempts an instrument note', async () => {
    const rig = simulatedRig()
    const note = { ...BEAT, instrument: 'drums', noteType: 'RedDrum' }
    expect(await rig.invoke(LIGHT.SIMULATE_INSTRUMENT_NOTE, note)).toEqual({ success: true })
    await vt.advance(500)
    expect(rig.lit()).toBeGreaterThan(0)

    await rig.participants.stopAll()
    await vt.advance(500)

    expect(rig.lit()).toBe(0)
    expect(rig.handlersAttached()).toBe(0)
    rig.dispose()
  })

  it.each([
    ['beat', LIGHT.SIMULATE_BEAT, BEAT, false],
    ['keyframe', LIGHT.SIMULATE_KEYFRAME, BEAT, false],
    ['measure', LIGHT.SIMULATE_MEASURE, BEAT, false],
    [
      'note',
      LIGHT.SIMULATE_INSTRUMENT_NOTE,
      { ...BEAT, instrument: 'drums', noteType: 'RedDrum' },
      { success: false, error: 'The simulation was stopped before it started.' },
    ],
  ])(
    'leaves the rig dark when Stop Test Cue overtakes a %s waiting its turn',
    async (_what, channel, payload, refused) => {
      let release = (): void => {}
      const rig = simulatedRig(new Promise<void>((resolve) => (release = resolve)))

      const simulated = rig.invoke(channel, payload)
      expect(await rig.invoke(LIGHT.STOP_TEST_EFFECT)).toBe(true)
      release()

      expect(await simulated).toEqual(refused)
      await vt.advance(500)
      expect(rig.lit()).toBe(0)
      expect(rig.handlersAttached()).toBe(0)
      rig.dispose()
    },
  )

  it('leaves the chains alone on a stop after a controller restart', async () => {
    const rig = simulatedRig()
    expect(await rig.invoke(LIGHT.SIMULATE_BEAT, BEAT)).toBe(true)
    const blackout = jest.spyOn(rig.fanout, 'blackout')

    rig.restart()
    await rig.invoke(LIGHT.STOP_TEST_EFFECT)

    expect(blackout).not.toHaveBeenCalled()
    rig.dispose()
  })
})
