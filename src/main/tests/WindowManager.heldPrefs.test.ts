import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { createFakeBrowserWindow as mockCreateFakeBrowserWindow } from './fakeBrowserWindow'

let mockAppData = ''
jest.mock('electron', () => ({
  app: {
    getPath: () => mockAppData,
    isPackaged: false,
    getAppPath: () =>
      jest.requireActual<typeof import('path')>('path').resolve(__dirname, '../../..'),
  },
  BrowserWindow: jest.fn((options: Record<string, unknown>) =>
    mockCreateFakeBrowserWindow(options),
  ),
  shell: { openExternal: jest.fn() },
  screen: {
    getAllDisplays: jest.fn(() => [{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }]),
    getPrimaryDisplay: jest.fn(() => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } })),
  },
}))
jest.mock('@electron-toolkit/utils', () => ({ is: { dev: false } }))
jest.mock('../rendererSessionSecurity', () => ({ denyWebContentsWillNavigate: jest.fn() }))

import { ConfigurationManager } from '../../services/configuration/ConfigurationManager'
import type { ControllerManager } from '../controllers/ControllerManager'
import { WindowManager } from '../WindowManager'

// Links need a privilege Windows does not give by default.
const itWithLinks = process.platform === 'win32' ? it.skip : it

describe('WindowManager with prefs.json held', () => {
  beforeEach(() => {
    for (const level of ['log', 'info', 'warn', 'error'] as const) {
      jest.spyOn(console, level).mockImplementation(() => {})
    }
    mockAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'window-held-prefs-'))
  })

  afterEach(() => {
    fs.rmSync(mockAppData, { recursive: true, force: true })
    jest.restoreAllMocks()
  })

  itWithLinks('writes nothing at the missing target of a prefs.json link at quit', async () => {
    const baseDir = path.join(mockAppData, 'Photonics.rocks')
    const syncTarget = path.join(mockAppData, 'Sync', 'prefs.json')
    fs.mkdirSync(baseDir, { recursive: true })
    fs.mkdirSync(path.dirname(syncTarget), { recursive: true })
    fs.symlinkSync(syncTarget, path.join(baseDir, 'prefs.json'))
    const config = new ConfigurationManager()
    expect(config.drainConfigCorruptRecovery().map((r) => r.reason)).toEqual(['linkTargetMissing'])
    const windows = new WindowManager()
    const manager: Pick<ControllerManager, 'getConfig'> = { getConfig: () => config }
    windows.setControllerManager(manager as ControllerManager)
    windows.createMainWindow()

    await windows.closeWindowsForQuit()
    await config.settled()

    expect(fs.existsSync(syncTarget)).toBe(false)
  })

  it("leaves a newer build's prefs.json as it is at quit and logs no error", async () => {
    const baseDir = path.join(mockAppData, 'Photonics.rocks')
    const prefsPath = path.join(baseDir, 'prefs.json')
    const stored = JSON.stringify({ version: 99, data: {} })
    fs.mkdirSync(baseDir, { recursive: true })
    fs.writeFileSync(prefsPath, stored)
    const config = new ConfigurationManager()
    const windows = new WindowManager()
    const manager: Pick<ControllerManager, 'getConfig'> = { getConfig: () => config }
    windows.setControllerManager(manager as ControllerManager)
    windows.createMainWindow()
    const errors = jest.mocked(console.error)
    errors.mockClear()

    await windows.closeWindowsForQuit()
    await config.settled()

    expect(fs.readFileSync(prefsPath, 'utf-8')).toBe(stored)
    expect(errors).not.toHaveBeenCalled()
  })
})
