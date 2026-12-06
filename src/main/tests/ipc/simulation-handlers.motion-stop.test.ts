import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'

jest.mock('../../utils/windowUtils', () => ({
  sendToAllWindows: jest.fn(),
  hasBrowserWindows: () => false,
  mainRuntimeBroadcaster: { emit: jest.fn() },
}))

import { ChainFanout } from '../../../photonics-dmx/controllers/ChainFanout'
import { RigChain } from '../../../photonics-dmx/controllers/RigChain'
import type { ClockSource } from '../../../photonics-dmx/controllers/sequencer/Clock'
import { CueRegistry } from '../../../photonics-dmx/cues/registries/CueRegistry'
import { CueStyle, type INetCue } from '../../../photonics-dmx/cues/interfaces/INetCue'
import { ConfigStrobeType, type RGBIO } from '../../../photonics-dmx/types'
import { MotionCueSimulator } from '../../controllers/MotionCueSimulator'
import { setupSimulationHandlers } from '../../ipc/simulation-handlers'
import { LIGHT } from '../../../shared/ipcChannels'
import { fakeIpcMain, simulationHost } from '../helpers/simulationHost'
import { OutputPacing } from '../../../photonics-dmx/controllers/outputPacing'

const GROUP = 'motion-stop-group'
const MOTION = { groupId: GROUP, cueId: 'still' }
const AIM: RGBIO = {
  red: 0,
  green: 0,
  blue: 0,
  intensity: 0,
  opacity: 0,
  blendMode: 'replace',
  pan: 60,
  tilt: 30,
}

function manualClock(): ClockSource & { tick: () => void } {
  const callbacks: Array<(deltaMs: number) => void> = []
  let now = 0
  return {
    getIntervalMs: () => 10,
    onTick: (cb) => void callbacks.push(cb),
    offTick: (cb) => {
      const i = callbacks.indexOf(cb)
      if (i !== -1) callbacks.splice(i, 1)
    },
    start: () => {},
    stop: () => {},
    isActive: () => true,
    getCurrentTimeMs: () => now,
    getAbsoluteTimeMs: () => now,
    getTickCount: () => 0,
    destroy: () => {},
    tick: () => {
      now += 10
      for (const cb of [...callbacks]) cb(10)
    },
  }
}

beforeEach(() => {
  const still: INetCue = {
    id: 'still',
    cueId: 'still',
    style: CueStyle.Primary,
    execute: () => {},
    retire: () => {},
  }
  CueRegistry.getInstance().reset()
  CueRegistry.getInstance().registerGroup({
    id: GROUP,
    name: 'motion stop',
    cues: new Map(),
    motionCues: new Map([['still', still]]),
  })
})

afterEach(() => {
  CueRegistry.getInstance().reset()
})

/** One rig chain whose head holds an aim, with the simulation handlers over it. */
function aimedRig() {
  const clock = manualClock()
  const chain = new RigChain({
    outputPacing: new OutputPacing(),
    rigId: 'rig',
    clock,
    isPrimary: true,
    config: {
      numLights: 0,
      lightLayout: { id: 'default-layout', label: 'Default Layout' },
      strobeType: ConfigStrobeType.None,
      frontLights: [],
      backLights: [],
      strobeLights: [],
    },
  })
  const fanout = new ChainFanout()
  fanout.setChains([chain])
  const sim = new MotionCueSimulator({ getChainFanout: () => fanout })
  const inputs = { yarg: false }
  const { ipcMain, invoke } = fakeIpcMain()
  setupSimulationHandlers(
    ipcMain,
    simulationHost({
      getMotionCueSimulator: () => sim,
      getChainFanout: () => fanout,
      getIsYargEnabled: () => inputs.yarg,
    }),
  )
  const panTilt = () => {
    clock.tick()
    const state = chain.lightStateManager.getLightState('mh')
    return { pan: state?.pan, tilt: state?.tilt }
  }
  /** Holds the aim on a layer, as a finished set-position leaves it, and answers what it reads. */
  const aim = () => {
    chain.lightTransitionController.setGeneratorLayerState('mh', 10, AIM)
    const held = panTilt()
    expect(held.pan).toBeDefined()
    expect(held.tilt).toBeDefined()
    return held
  }
  return { invoke, sim, inputs, aim, panTilt, dispose: () => chain.dispose() }
}

describe('STOP_MOTION_CUE_SIMULATION', () => {
  it('leaves the aim a live input holds', async () => {
    const rig = aimedRig()
    rig.inputs.yarg = true
    const held = rig.aim()

    expect(await rig.invoke(LIGHT.STOP_MOTION_CUE_SIMULATION)).toEqual({ success: true })

    expect(rig.panTilt()).toEqual(held)
    rig.dispose()
  })

  it('leaves the aim alone when no simulation ran', async () => {
    const rig = aimedRig()
    const held = rig.aim()

    await rig.invoke(LIGHT.STOP_MOTION_CUE_SIMULATION)

    expect(rig.panTilt()).toEqual(held)
    rig.dispose()
  })

  it('ends a simulation a live input took over and leaves the input its aim', async () => {
    const rig = aimedRig()
    expect(await rig.invoke(LIGHT.START_YARG_MOTION_CUE_SIMULATION, MOTION)).toEqual({
      success: true,
    })
    rig.inputs.yarg = true
    const held = rig.aim()

    await rig.invoke(LIGHT.STOP_MOTION_CUE_SIMULATION)

    expect(rig.sim.activeDomains()).toEqual({ yarg: false, rb3: false, audio: false })
    expect(rig.panTilt()).toEqual(held)
    rig.dispose()
  })

  it('homes the heads after a simulation it ran', async () => {
    const rig = aimedRig()
    await rig.invoke(LIGHT.START_YARG_MOTION_CUE_SIMULATION, MOTION)
    rig.aim()

    await rig.invoke(LIGHT.STOP_MOTION_CUE_SIMULATION)

    expect(rig.panTilt()).toEqual({ pan: undefined, tilt: undefined })
    rig.dispose()
  })
})
