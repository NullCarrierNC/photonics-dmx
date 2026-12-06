import { describe, expect, it, jest } from '@jest/globals'

jest.mock('electron', () => ({
  app: { getVersion: () => '0.0.0' },
  ipcMain: { handle: jest.fn() },
}))

jest.mock('../../utils/windowUtils', () => ({ sendToAllWindows: jest.fn() }))

import { ipcMain } from 'electron'
import { MasterOutputState } from '../../../photonics-dmx/controllers/MasterOutputState'
import { registerPreferencesDiagnosticsConfigHandlers } from '../../ipc/config/preferences-handlers'
import { setupMasterOutputHandlers } from '../../ipc/master-output-handlers'
import { CONFIG, LIGHT } from '../../../shared/ipcChannels'
import { calledFromRenderer } from '../helpers/rendererEvent'

type Handler = (event: unknown, payload: unknown) => Promise<unknown>

/**
 * The sidebar's two writers, SET_MASTER_OUTPUT on every change and SAVE_PREFS once a gesture ends,
 * against a config whose write lands when the test says so.
 */
function setup() {
  const master = new MasterOutputState()
  const changes = jest.fn()
  master.subscribe(changes)
  let prefs: Record<string, unknown> = { masterDimmerPercent: 100, strobeOutputEnabled: true }
  const writes: Array<() => void> = []
  const config = {
    updatePreferences: (updates: Record<string, unknown>) =>
      new Promise<void>((resolve) => {
        writes.push(() => {
          prefs = { ...prefs, ...updates }
          resolve()
        })
      }),
    getAllPreferences: () => prefs,
  }
  // Only the members these two handlers reach.
  const controllerManager = {
    getConfig: () => config,
    getMasterOutput: () => master,
  } as never
  jest.mocked(ipcMain.handle).mockClear()
  registerPreferencesDiagnosticsConfigHandlers(ipcMain, controllerManager, () => {})
  setupMasterOutputHandlers(ipcMain, controllerManager)
  const handler = (channel: string): Handler =>
    calledFromRenderer(
      jest.mocked(ipcMain.handle).mock.calls.find(([c]) => c === channel)![1] as Handler,
    )
  return {
    master,
    changes,
    savePrefs: handler(CONFIG.SAVE_PREFS),
    setMaster: handler(LIGHT.SET_MASTER_OUTPUT),
    landWrite: () => writes.shift()!(),
  }
}

describe('a master output save landing after a newer live change', () => {
  it('leaves the dimmer where the fader last put it', async () => {
    const { master, savePrefs, setMaster, landWrite } = setup()

    await setMaster({}, { dimmerPercent: 50 })
    const save = savePrefs({}, { masterDimmerPercent: 50 })
    await setMaster({}, { dimmerPercent: 0 })
    landWrite()

    expect(await save).toEqual({ success: true })
    expect(master.getDimmerPercent()).toBe(0)
  })

  it('leaves the strobe gate where the last toggle put it', async () => {
    const { master, savePrefs, setMaster, landWrite } = setup()

    await setMaster({}, { strobeOutputEnabled: false })
    const first = savePrefs({}, { strobeOutputEnabled: false })
    await setMaster({}, { strobeOutputEnabled: true })
    const second = savePrefs({}, { strobeOutputEnabled: true })
    landWrite()
    await first

    expect(master.isStrobeOutputEnabled()).toBe(true)
    landWrite()
    await second
    expect(master.isStrobeOutputEnabled()).toBe(true)
  })

  it('applies a saved level that differs from the live one when the save started', async () => {
    const { master, changes, savePrefs, landWrite } = setup()
    master.setDimmerPercent(80)
    changes.mockClear()

    const save = savePrefs({}, { masterDimmerPercent: 30 })
    landWrite()
    await save

    expect(master.getDimmerPercent()).toBe(30)
    expect(changes).toHaveBeenCalledTimes(1)
  })
})
