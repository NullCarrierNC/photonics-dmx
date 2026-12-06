/**
 * IPC tests for setupMasterOutputHandlers. The behaviour worth pinning is that every accepted
 * change reaches the master output's subscribers once, since the publisher's re-emit is what makes
 * a blackout reach an idle rig, and that a rejected payload changes nothing.
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { LIGHT, RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import { setupMasterOutputHandlers, toggleMasterBlackout } from '../../ipc/master-output-handlers'
import {
  MasterOutputState,
  type MasterOutputSnapshot,
} from '../../../photonics-dmx/controllers/MasterOutputState'
import { calledFromRenderer } from '../helpers/rendererEvent'

const mockIpcMain = {
  handle: jest.fn() as jest.MockedFunction<(...args: unknown[]) => void>,
  on: jest.fn() as jest.MockedFunction<(...args: unknown[]) => void>,
}

jest.mock('electron', () => ({
  get ipcMain() {
    return mockIpcMain
  },
}))

const sendToAllWindows = jest.fn()
jest.mock('../../utils/windowUtils', () => ({
  sendToAllWindows: (channel: string, payload: unknown) => sendToAllWindows(channel, payload),
}))

function getHandler(channel: string): (e: unknown, d: unknown) => unknown {
  const calls = (mockIpcMain.handle as jest.Mock).mock.calls
  for (let i = calls.length - 1; i >= 0; i--) {
    if (calls[i][0] === channel) {
      return calledFromRenderer(calls[i][1] as (e: unknown, d: unknown) => unknown)
    }
  }
  throw new Error(`no handler for ${channel}`)
}

/** Handlers over a master output at `initial`, with a subscriber counting what changes after. */
function setup(initial: Partial<MasterOutputSnapshot> = {}): {
  master: MasterOutputState
  changes: jest.Mock
} {
  const master = new MasterOutputState()
  master.update(initial)
  const changes = jest.fn()
  master.subscribe(changes)
  setupMasterOutputHandlers(mockIpcMain as never, { getMasterOutput: () => master } as never)
  return { master, changes }
}

describe('master output handlers', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('reports the current state', async () => {
    const { master } = setup()
    master.setDimmerPercent(60)
    master.setBlackout(true)

    expect(await getHandler(LIGHT.GET_MASTER_OUTPUT)({}, undefined)).toEqual({
      dimmerPercent: 60,
      blackout: true,
      strobeOutputEnabled: true,
      accessoriesOutputEnabled: true,
    })
  })

  it('applies a partial update and notifies once', async () => {
    const { master, changes } = setup({ dimmerPercent: 80 })

    const result = await getHandler(LIGHT.SET_MASTER_OUTPUT)({}, { blackout: true })

    expect(result).toEqual({
      success: true,
      state: {
        dimmerPercent: 80,
        blackout: true,
        strobeOutputEnabled: true,
        accessoriesOutputEnabled: true,
      },
    })
    // Omitted fields are untouched, so the fader survives a blackout toggle.
    expect(master.getDimmerPercent()).toBe(80)
    expect(changes).toHaveBeenCalledTimes(1)
  })

  it('applies all three fields together', async () => {
    const { master, changes } = setup()

    await getHandler(LIGHT.SET_MASTER_OUTPUT)(
      {},
      { dimmerPercent: 25, blackout: true, strobeOutputEnabled: false },
    )

    expect(master.getSnapshot()).toEqual({
      dimmerPercent: 25,
      blackout: true,
      strobeOutputEnabled: false,
      accessoriesOutputEnabled: true,
    })
    expect(changes).toHaveBeenCalledTimes(1)
  })

  it('rejects an out-of-range level without touching state or output', async () => {
    const { master, changes } = setup({ dimmerPercent: 70 })

    const result = await getHandler(LIGHT.SET_MASTER_OUTPUT)({}, { dimmerPercent: 300 })

    expect(result).toMatchObject({ success: false })
    expect(master.getDimmerPercent()).toBe(70)
    expect(changes).not.toHaveBeenCalled()
  })

  it('rejects a payload it does not recognise', async () => {
    const { changes } = setup()

    expect(await getHandler(LIGHT.SET_MASTER_OUTPUT)({}, { nonsense: 1 })).toMatchObject({
      success: false,
    })
    expect(await getHandler(LIGHT.SET_MASTER_OUTPUT)({}, 'blackout')).toMatchObject({
      success: false,
    })
    expect(changes).not.toHaveBeenCalled()
  })

  describe('announcing blackout to the other windows', () => {
    it('tells every window when blackout changes', async () => {
      setup()

      await getHandler(LIGHT.SET_MASTER_OUTPUT)({}, { blackout: true })

      expect(sendToAllWindows).toHaveBeenCalledWith(RENDERER_RECEIVE.MASTER_OUTPUT_CHANGED, {
        dimmerPercent: 100,
        blackout: true,
        strobeOutputEnabled: true,
        accessoriesOutputEnabled: true,
      })
    })

    it('says nothing when the write leaves blackout where it was', async () => {
      setup({ blackout: true })

      await getHandler(LIGHT.SET_MASTER_OUTPUT)({}, { blackout: true })

      expect(sendToAllWindows).not.toHaveBeenCalled()
    })

    it('says nothing about a fader move', async () => {
      setup()

      // The fader writes on every change, so announcing these would be a message per frame of a
      // drag to every window, and no window but the sidebar's own shows the level.
      await getHandler(LIGHT.SET_MASTER_OUTPUT)({}, { dimmerPercent: 60 })
      await getHandler(LIGHT.SET_MASTER_OUTPUT)({}, { strobeOutputEnabled: false })

      expect(sendToAllWindows).not.toHaveBeenCalled()
    })
  })

  describe('toggleMasterBlackout', () => {
    it('inverts what main holds and announces it', () => {
      const master = new MasterOutputState()
      const changes = jest.fn()
      master.subscribe(changes)
      const controllerManager = { getMasterOutput: () => master }

      expect(toggleMasterBlackout(controllerManager as never).blackout).toBe(true)
      expect(changes).toHaveBeenCalledTimes(1)
      expect(toggleMasterBlackout(controllerManager as never).blackout).toBe(false)
      expect(sendToAllWindows).toHaveBeenCalledTimes(2)
    })
  })
})
