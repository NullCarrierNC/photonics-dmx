import { afterEach, describe, expect, it, jest } from '@jest/globals'

jest.mock('../../utils/windowUtils', () => ({
  sendToAllWindows: jest.fn(),
  hasBrowserWindows: () => false,
  mainRuntimeBroadcaster: { emit: jest.fn() },
}))

import { MotionCueSimulator } from '../../controllers/MotionCueSimulator'
import { TestEffectRunner } from '../../controllers/TestEffectRunner'
import { setupSimulationHandlers } from '../../ipc/simulation-handlers'
import { LIGHT } from '../../../shared/ipcChannels'
import { CueStyle } from '../../../photonics-dmx/cues/interfaces/INetCue'
import { waitFor } from '../../../photonics-dmx/tests/helpers/waitFor'
import { listenerStub, stubbedManager } from '../controllers/lifecycleStub'
import { fakeIpcMain, oneChain } from '../helpers/simulationHost'

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

describe('console entry', () => {
  let runner: TestEffectRunner

  afterEach(async () => {
    await runner.stopTestEffect()
  })

  function consoleManager() {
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
    const { ipcMain, invoke } = fakeIpcMain()
    setupSimulationHandlers(ipcMain, manager)
    return { manager, invoke, dispatched, sim }
  }

  it('stops a running test effect', async () => {
    const { manager, invoke, dispatched } = consoleManager()
    expect(await invoke(LIGHT.START_TEST_EFFECT, { effectId: 'Chorus' })).toEqual({
      success: true,
    })
    await waitFor(() => dispatched.count > 0)
    expect(dispatched.count).toBeGreaterThan(0)

    expect(await manager.enableConsoleMode('A')).toEqual({ success: true })
    const atEntry = dispatched.count
    await sleep(100)

    expect(dispatched.count).toBe(atEntry)
  })

  it('stops a running motion simulation', async () => {
    const { manager, sim } = consoleManager()
    sim.setNetCue('yarg', {
      id: 'm1',
      cueId: 'm1',
      style: CueStyle.Primary,
      execute: () => {},
      retire: () => {},
    })

    expect(await manager.enableConsoleMode('A')).toEqual({ success: true })

    expect(sim.hasNetCueActive('yarg')).toBe(false)
  })
})
