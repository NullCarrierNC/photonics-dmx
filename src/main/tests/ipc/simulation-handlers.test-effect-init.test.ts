import { beforeEach, describe, expect, it, jest } from '@jest/globals'

jest.mock('../../utils/windowUtils', () => ({
  sendToAllWindows: jest.fn(),
}))

import { setupSimulationHandlers } from '../../ipc/simulation-handlers'
import { LIGHT } from '../../../shared/ipcChannels'
import { CueType } from '../../../photonics-dmx/cues/types/cueTypes'
import { fakeIpcMain, simulationHost } from '../helpers/simulationHost'

describe.each([
  { channel: LIGHT.START_TEST_EFFECT, effectId: CueType.Cool_Automatic },
  { channel: LIGHT.START_RB3_TEST_EFFECT, effectId: CueType.Strobe_Fast },
])('$channel with the graph down', ({ channel, effectId }) => {
  let invoke: ReturnType<typeof fakeIpcMain>['invoke']
  let init: jest.Mock<() => Promise<void>>
  let starts: jest.Mock<() => void>

  beforeEach(() => {
    init = jest.fn(async () => {})
    starts = jest.fn()
    const ipc = fakeIpcMain()
    invoke = ipc.invoke
    setupSimulationHandlers(
      ipc.ipcMain,
      simulationHost({
        getIsInitialized: () => false,
        init,
        getTestEffectRunner: () => ({
          startTestEffect: starts,
          setRb3LedState: () => {},
          setStarPower: () => {},
        }),
      }),
    )
  })

  it('brings the graph up before it starts the runner', async () => {
    init.mockImplementation(async () => {
      expect(starts).not.toHaveBeenCalled()
    })

    expect(await invoke(channel, { effectId })).toEqual({ success: true })
    expect(init).toHaveBeenCalledTimes(1)
    expect(starts).toHaveBeenCalledTimes(1)
  })

  it('answers a failed init as a failure and starts nothing', async () => {
    init.mockRejectedValue(new Error('cue folder unreadable'))

    expect(await invoke(channel, { effectId })).toEqual({
      success: false,
      error: 'cue folder unreadable',
    })
    expect(starts).not.toHaveBeenCalled()
  })
})
