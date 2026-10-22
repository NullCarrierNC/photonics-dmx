import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'

jest.mock('../../utils/windowUtils', () => ({
  sendToAllWindows: jest.fn(),
  hasBrowserWindows: () => false,
  mainRuntimeBroadcaster: { emit: jest.fn() },
}))

import { CueRegistry } from '../../../photonics-dmx/cues/registries/CueRegistry'
import { CueStyle, type INetCue } from '../../../photonics-dmx/cues/interfaces/INetCue'
import { MotionCueSimulator } from '../../controllers/MotionCueSimulator'
import { setupSimulationHandlers } from '../../ipc/simulation-handlers'
import { LIGHT } from '../../../shared/ipcChannels'
import { fakeIpcMain, oneChain, simulationHost } from '../helpers/simulationHost'

const GROUP = 'page-gone-group'
const MOTION = { groupId: GROUP, cueId: 'sweep' }

beforeEach(() => {
  const sweep: INetCue = {
    id: 'sweep',
    cueId: 'sweep',
    style: CueStyle.Primary,
    execute: () => {},
    retire: () => {},
  }
  CueRegistry.getInstance().reset()
  CueRegistry.getInstance().registerGroup({
    id: GROUP,
    name: 'page gone',
    cues: new Map(),
    motionCues: new Map([['sweep', sweep]]),
  })
})

afterEach(() => {
  CueRegistry.getInstance().reset()
})

/** The simulation handlers over one chain, with the stops they make counted. */
function simulationPage() {
  const fanout = oneChain()
  const sim = new MotionCueSimulator({ getChainFanout: () => fanout })
  const stopTestEffect = jest.fn(async () => {})
  const stopMotion = jest.spyOn(sim, 'stop')
  const blackout = jest.spyOn(fanout, 'blackout')
  const ipc = fakeIpcMain()
  setupSimulationHandlers(
    ipc.ipcMain,
    simulationHost({
      getChainFanout: () => fanout,
      getMotionCueSimulator: () => sim,
      stopTestEffect,
    }),
  )
  return { ...ipc, stopTestEffect, stopMotion, blackout }
}

const settle = () => new Promise((resolve) => setImmediate(resolve))

describe.each(['destroyed', 'render-process-gone'])('a page that emits %s', (gone) => {
  it('stops the test cue it started', async () => {
    const run = simulationPage()
    await run.invoke(LIGHT.START_TEST_EFFECT, { effectId: 'Cool_Automatic' })

    run.page.emit(gone)
    await settle()

    expect(run.stopTestEffect).toHaveBeenCalledTimes(1)
  })

  it('ends the simulated cue it left on the chains', async () => {
    const run = simulationPage()
    await run.invoke(LIGHT.SIMULATE_BEAT, { effectId: 'Cool_Automatic' })

    run.page.emit(gone)
    await settle()

    expect(run.blackout).toHaveBeenCalledWith(0)
  })

  it('stops the motion simulation it started', async () => {
    const run = simulationPage()
    expect(await run.invoke(LIGHT.START_YARG_MOTION_CUE_SIMULATION, MOTION)).toEqual({
      success: true,
    })

    run.page.emit(gone)
    await settle()

    expect(run.stopMotion).toHaveBeenCalledTimes(1)
  })
})

describe('a simulation another page started since', () => {
  it('stops with the page that started it last', async () => {
    const run = simulationPage()
    const other = new EventEmitter()
    await run.invoke(LIGHT.START_TEST_EFFECT, { effectId: 'Cool_Automatic' })
    await run.invokeFrom(other, LIGHT.START_TEST_EFFECT, { effectId: 'Cool_Automatic' })

    run.page.emit('destroyed')
    await settle()
    expect(run.stopTestEffect).not.toHaveBeenCalled()

    other.emit('destroyed')
    await settle()
    expect(run.stopTestEffect).toHaveBeenCalledTimes(1)
  })
})
