import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'

jest.mock('../../utils/windowUtils', () => ({
  sendToAllWindows: jest.fn(),
}))

import { setupSimulationHandlers } from '../../ipc/simulation-handlers'
import { LIGHT } from '../../../shared/ipcChannels'
import { ChainFanout } from '../../../photonics-dmx/controllers/ChainFanout'
import type { RigChain } from '../../../photonics-dmx/controllers/RigChain'
import { ManualTestClock } from '../../../photonics-dmx/tests/helpers/sequencerHarness'
import { buildNoRigChain } from '../../controllers/noRigChain'
import { fakeIpcMain, simulationHost } from '../helpers/simulationHost'
import { OutputPacing } from '../../../photonics-dmx/controllers/outputPacing'

const REFUSED = { success: false, error: 'Activate a rig before simulating cues' }

describe('simulation IPC handlers while no rig is active', () => {
  let chain: RigChain
  let invoke: ReturnType<typeof fakeIpcMain>['invoke']
  let startTestEffect: jest.Mock

  beforeEach(() => {
    chain = buildNoRigChain(new ManualTestClock(), new OutputPacing())
    const fanout = new ChainFanout()
    fanout.setChains([chain])
    startTestEffect = jest.fn()
    const ipc = fakeIpcMain()
    invoke = ipc.invoke
    setupSimulationHandlers(
      ipc.ipcMain,
      simulationHost({
        getChainFanout: () => fanout,
        getTestEffectRunner: () => ({
          startTestEffect,
          setRb3LedState: () => {},
          setStarPower: () => {},
        }),
      }),
    )
  })

  afterEach(() => {
    chain.dispose()
  })

  it('refuses a test effect on either runner with the reason', async () => {
    expect(await invoke(LIGHT.START_TEST_EFFECT, { effectId: 'Strobe_Fast' })).toEqual(REFUSED)
    expect(await invoke(LIGHT.START_RB3_TEST_EFFECT, { effectId: 'Strobe_Fast' })).toEqual(REFUSED)
    expect(startTestEffect).not.toHaveBeenCalled()
  })

  it('refuses a motion simulation with the reason', async () => {
    expect(
      await invoke(LIGHT.START_YARG_MOTION_CUE_SIMULATION, { groupId: 'g', cueId: 'c' }),
    ).toEqual(REFUSED)
  })
})
