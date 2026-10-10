import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

let appData = ''
jest.mock('electron', () => ({
  app: { getPath: () => appData, getVersion: () => '0.0.0' },
  ipcMain: { handle: jest.fn() },
}))

jest.mock('../../utils/windowUtils', () => ({
  sendToAllWindows: jest.fn(),
  hasBrowserWindows: () => false,
  mainRuntimeBroadcaster: { emit: jest.fn() },
}))

import { ipcMain } from 'electron'
import { ConfigurationManager } from '../../../services/configuration/ConfigurationManager'
import { ControllerManager } from '../../controllers/ControllerManager'
import { registerPreferencesDiagnosticsConfigHandlers } from '../../ipc/config/preferences-handlers'
import { CONFIG } from '../../../shared/ipcChannels'
import { calledFromRenderer } from '../helpers/rendererEvent'

type Handler = (event: unknown, payload: unknown) => Promise<unknown>

let config: ConfigurationManager

beforeEach(() => {
  appData = fs.mkdtempSync(path.join(os.tmpdir(), 'photonics-save-game-mode-'))
  config = new ConfigurationManager()
})

afterEach(async () => {
  await config.settled()
  fs.rmSync(appData, { recursive: true, force: true })
})

/** SAVE_PREFS over the test's config, as the page calls it. */
function savePrefs(payload: unknown): Promise<unknown> {
  jest.mocked(ipcMain.handle).mockClear()
  registerPreferencesDiagnosticsConfigHandlers(ipcMain, new ControllerManager({ config }), () => {})
  const handler = jest
    .mocked(ipcMain.handle)
    .mock.calls.find(([channel]) => channel === CONFIG.SAVE_PREFS)![1] as Handler
  return calledFromRenderer(handler)({}, payload)
}

/** The audio game mode prefs.json holds. */
async function storedGameMode(): Promise<unknown> {
  await config.settled()
  const file = path.join(appData, 'Photonics.rocks', 'prefs.json')
  return JSON.parse(fs.readFileSync(file, 'utf-8')).data.audioGameMode
}

describe('SAVE_PREFS audio game mode', () => {
  beforeEach(async () => {
    await config.setAudioGameModeConfig({ enabled: false, cueDurationMin: 30, cueDurationMax: 60 })
  })

  it('keeps the stored fields a save leaves out', async () => {
    const result = await savePrefs({ audioGameMode: { enabled: true } })

    expect(result).toEqual({ success: true })
    expect(await storedGameMode()).toEqual({
      enabled: true,
      cueDurationMin: 30,
      cueDurationMax: 60,
    })
  })

  it('checks a bound the save sets against the stored other bound', async () => {
    const accepted = await savePrefs({ audioGameMode: { cueDurationMin: 40 } })
    const refused = await savePrefs({ audioGameMode: { cueDurationMax: 25 } })

    expect(accepted).toEqual({ success: true })
    expect(refused).toEqual(expect.objectContaining({ success: false }))
    expect(await storedGameMode()).toEqual({
      enabled: false,
      cueDurationMin: 40,
      cueDurationMax: 60,
    })
  })
})
