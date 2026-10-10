import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

let appData = ''
jest.mock('electron', () => ({
  app: { getPath: () => appData },
  ipcMain: { handle: jest.fn(), on: jest.fn() },
  dialog: { showSaveDialog: jest.fn() },
}))

jest.mock('../../utils/windowUtils', () => ({
  sendToAllWindows: jest.fn(),
  hasBrowserWindows: () => false,
  mainRuntimeBroadcaster: { emit: jest.fn() },
}))

/** The folder whose writes land only their first bytes and then fail, when a test sets it. */
let mockFullFolder: string | null = null
jest.mock('fs/promises', () => {
  const actual = jest.requireActual<typeof import('fs/promises')>('fs/promises')
  const nodePath = jest.requireActual<typeof import('path')>('path')
  return {
    ...actual,
    writeFile: async (file: string, data: string, encoding: BufferEncoding) => {
      if (nodePath.dirname(String(file)) !== mockFullFolder) {
        return actual.writeFile(file, data, encoding)
      }
      await actual.writeFile(file, data.slice(0, 10), encoding)
      throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })
    },
  }
})

import { dialog, ipcMain } from 'electron'
import { ConfigurationManager } from '../../../services/configuration/ConfigurationManager'
import { ControllerManager } from '../../controllers/ControllerManager'
import { registerLightsRigsConfigHandlers } from '../../ipc/config/lights-rigs-handlers'
import { RIGS } from '../../../shared/ipcChannels'
import { ConfigStrobeType, type DmxRig } from '../../../photonics-dmx/types'
import { calledFromRenderer } from '../helpers/rendererEvent'

type Handler = (event: unknown, rigId: unknown) => Promise<unknown>

const RIG: DmxRig = {
  id: 'r1',
  name: 'My Rig',
  active: true,
  config: {
    numLights: 0,
    lightLayout: { id: 'front', label: 'Front only' },
    strobeType: ConfigStrobeType.None,
    frontLights: [],
    backLights: [],
    strobeLights: [],
  },
}

let config: ConfigurationManager
let exportDir: string
let exportPath: string

beforeEach(async () => {
  appData = fs.mkdtempSync(path.join(os.tmpdir(), 'photonics-rig-export-'))
  exportDir = path.join(appData, 'exports')
  exportPath = path.join(exportDir, 'My Rig.json')
  fs.mkdirSync(exportDir)
  config = new ConfigurationManager()
  await config.saveDmxRig(RIG)
  jest.mocked(dialog.showSaveDialog).mockResolvedValue({ canceled: false, filePath: exportPath })
})

afterEach(async () => {
  mockFullFolder = null
  await config.settled()
  fs.rmSync(appData, { recursive: true, force: true })
})

/** RIGS.EXPORT over the test's config, as the page calls it. */
function exportRig(rigId: string): Promise<unknown> {
  jest.mocked(ipcMain.handle).mockClear()
  registerLightsRigsConfigHandlers(ipcMain, new ControllerManager({ config }))
  const handler = jest
    .mocked(ipcMain.handle)
    .mock.calls.find(([channel]) => channel === RIGS.EXPORT)![1] as Handler
  return calledFromRenderer(handler)({}, rigId)
}

describe('rig export', () => {
  it('writes the rig to the chosen file and returns its path', async () => {
    const result = await exportRig('r1')

    expect(result).toEqual({ success: true, path: exportPath })
    expect(JSON.parse(fs.readFileSync(exportPath, 'utf-8'))).toMatchObject({
      type: 'photonics-rig',
      rig: { id: 'r1', name: 'My Rig', active: true },
    })
    expect(fs.readdirSync(exportDir)).toEqual(['My Rig.json'])
  })

  it('leaves an earlier export whole when the write fails part way', async () => {
    const earlier = JSON.stringify({ type: 'photonics-rig', earlier: true })
    fs.writeFileSync(exportPath, earlier)
    mockFullFolder = exportDir

    expect(await exportRig('r1')).toEqual(expect.objectContaining({ success: false }))

    expect(fs.readFileSync(exportPath, 'utf-8')).toBe(earlier)
    expect(fs.readdirSync(exportDir)).toEqual(['My Rig.json'])
  })
})
