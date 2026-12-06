/**
 * IPC tests for registerLightsRigsConfigHandlers (SAVE_MY_LIGHTS and related config).
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { dialog } from 'electron'
import * as fs from 'fs'
import { writeFile, readFile } from 'fs/promises'
import * as os from 'os'
import * as path from 'path'
import { ConfigurationManager } from '../../../services/configuration/ConfigurationManager'
import { ConfigStrobeType, type DmxRig } from '../../../photonics-dmx/types'
import { CONFIG, RIGS } from '../../../shared/ipcChannels'
import { registerLightsRigsConfigHandlers } from '../../ipc/config/lights-rigs-handlers'
import { validateDmxFixturesArray, validateDmxRigPayload } from '../../ipc/inputValidation'
import { calledFromRenderer } from '../helpers/rendererEvent'

const mockIpcMain = {
  handle: jest.fn() as jest.MockedFunction<(...args: unknown[]) => void>,
  on: jest.fn() as jest.MockedFunction<(...args: unknown[]) => void>,
}

const saveUserLights = jest.fn(async () => false) as jest.MockedFunction<
  (fixtures: unknown) => Promise<boolean>
>
const restartControllers = jest.fn(async () => {}) as jest.MockedFunction<() => Promise<void>>
const getDmxRig = jest.fn() as jest.MockedFunction<(id: string) => unknown>
const getUserLights = jest.fn(() => [] as unknown[]) as jest.MockedFunction<() => unknown[]>
const mockGetConfig = jest.fn(() => ({
  saveUserLights,
  getDmxRig,
  getUserLights,
}))

const mockControllerManager = {
  getConfig: mockGetConfig,
  restartControllers,
} as unknown as {
  getConfig: () => ReturnType<typeof mockGetConfig>
  restartControllers: typeof restartControllers
}

/** The app data folder `app.getPath` hands a real ConfigurationManager, set per test. */
let mockAppData = ''

// Self-contained factories (no outer-const references): the handler value-imports `dialog` and
// `fs/promises`, so these factories run at module load, before module-body consts initialize.
// `app.getPath` reads `mockAppData` only when called, which is after the module body has run.
// `ipcMain` reaches the handler via its parameter (mockIpcMain), so electron's stub is unused.
jest.mock('electron', () => ({
  app: { getPath: () => mockAppData },
  ipcMain: { handle: jest.fn(), on: jest.fn() },
  dialog: { showSaveDialog: jest.fn(), showOpenDialog: jest.fn() },
}))

// A real ConfigurationManager writes through the rest of `fs/promises` and through `writeFile`,
// which reaches the disk unless a test gives it another answer.
jest.mock('fs/promises', () => {
  const actual = jest.requireActual<typeof import('fs/promises')>('fs/promises')
  return {
    ...actual,
    writeFile: jest.fn(actual.writeFile),
    readFile: jest.fn(),
    stat: jest.fn(() => Promise.resolve({ size: 2048 })),
  }
})

type AsyncMock = jest.Mock<(...args: unknown[]) => Promise<unknown>>
const mockShowSaveDialog = dialog.showSaveDialog as unknown as AsyncMock
const mockShowOpenDialog = dialog.showOpenDialog as unknown as AsyncMock
const mockWriteFile = writeFile as unknown as AsyncMock
const mockReadFile = readFile as unknown as AsyncMock
const mockStat = jest.requireMock<{ stat: AsyncMock }>('fs/promises').stat

jest.mock('../../utils/windowUtils', () => ({
  sendToAllWindows: jest.fn(),
}))

jest.mock('../../ipc/inputValidation', () => ({
  ...jest.requireActual<typeof import('../../ipc/inputValidation')>('../../ipc/inputValidation'),
  validateDmxFixturesArray: jest.fn(),
  validateDmxRigPayload: jest.fn(),
}))

function getSaveMyLightsHandler(): (
  event: unknown,
  data: unknown,
) => Promise<{
  success: boolean
  error?: string
}> {
  const calls = (mockIpcMain.handle as jest.Mock).mock.calls
  for (let i = calls.length - 1; i >= 0; i--) {
    if (calls[i][0] === CONFIG.SAVE_MY_LIGHTS) {
      return calledFromRenderer(
        calls[i][1] as (
          event: unknown,
          data: unknown,
        ) => Promise<{
          success: boolean
          error?: string
        }>,
      )
    }
  }
  throw new Error('SAVE_MY_LIGHTS handler not registered')
}

describe('registerLightsRigsConfigHandlers (SAVE_MY_LIGHTS)', () => {
  const validateDmx = validateDmxFixturesArray as jest.MockedFunction<
    typeof validateDmxFixturesArray
  >

  beforeEach(() => {
    jest.clearAllMocks()
    saveUserLights.mockResolvedValue(false)
    restartControllers.mockResolvedValue(undefined)
  })

  it('returns a validation error for invalid myLights payload', async () => {
    registerLightsRigsConfigHandlers(mockIpcMain as any, mockControllerManager as any)
    validateDmx.mockReturnValue({ ok: false, error: 'bad fixtures' })

    const h = getSaveMyLightsHandler()
    const r = await h(null, null)

    expect(r).toEqual({ success: false, error: 'bad fixtures' })
    expect(saveUserLights).not.toHaveBeenCalled()
  })

  it('persists and returns success for valid myLights', async () => {
    registerLightsRigsConfigHandlers(mockIpcMain as any, mockControllerManager as any)
    const fixtures = [{ id: 'a' }] as any
    validateDmx.mockReturnValue({ ok: true, value: fixtures })

    const h = getSaveMyLightsHandler()
    const r = await h(null, [])

    expect(r).toEqual({ success: true })
    expect(saveUserLights).toHaveBeenCalledWith(fixtures)
  })

  it('returns ipcError when the save rejects', async () => {
    registerLightsRigsConfigHandlers(mockIpcMain as any, mockControllerManager as any)
    const fixtures = [{ id: 'a' }] as any
    validateDmx.mockReturnValue({ ok: true, value: fixtures })
    saveUserLights.mockRejectedValue(new Error('disk full'))

    const h = getSaveMyLightsHandler()
    const r = await h(null, [])

    expect(r).toEqual({ success: false, error: 'disk full' })
  })

  it('restarts controllers when the rig sync reports changes', async () => {
    registerLightsRigsConfigHandlers(mockIpcMain as any, mockControllerManager as any)
    validateDmx.mockReturnValue({ ok: true, value: [{ id: 'a' }] as any })
    saveUserLights.mockResolvedValue(true)

    const h = getSaveMyLightsHandler()
    const r = await h(null, [])

    expect(r).toEqual({ success: true })
    expect(saveUserLights).toHaveBeenCalledTimes(1)
    expect(restartControllers).toHaveBeenCalledTimes(1)
  })

  it('does NOT restart controllers when rig sync reports no changes', async () => {
    registerLightsRigsConfigHandlers(mockIpcMain as any, mockControllerManager as any)
    validateDmx.mockReturnValue({ ok: true, value: [{ id: 'a' }] as any })
    saveUserLights.mockResolvedValue(false)

    const h = getSaveMyLightsHandler()
    const r = await h(null, [])

    expect(r).toEqual({ success: true })
    expect(saveUserLights).toHaveBeenCalledTimes(1)
    expect(restartControllers).not.toHaveBeenCalled()
  })
})

function getHandler(
  channel: string,
): (event: unknown, arg: unknown) => Promise<Record<string, unknown>> {
  const calls = (mockIpcMain.handle as jest.Mock).mock.calls
  for (let i = calls.length - 1; i >= 0; i--) {
    if (calls[i][0] === channel) {
      return calledFromRenderer(
        calls[i][1] as (event: unknown, arg: unknown) => Promise<Record<string, unknown>>,
      )
    }
  }
  throw new Error(`${channel} handler not registered`)
}

/** Registers the handlers on the mock ipcMain over a stand-in for the controller manager. */
function registerOver(controllers: object): void {
  registerLightsRigsConfigHandlers(mockIpcMain as never, controllers as never)
}

describe('registerLightsRigsConfigHandlers (RIGS export / import)', () => {
  const validateRig = validateDmxRigPayload as jest.MockedFunction<typeof validateDmxRigPayload>

  const exampleRig = {
    id: 'r1',
    name: 'My Rig',
    active: true,
    config: {
      numLights: 0,
      lightLayout: { id: 'front', label: 'Front only' },
      strobeType: 'None',
      frontLights: [],
      backLights: [],
      strobeLights: [],
    },
  }

  beforeEach(() => {
    jest.clearAllMocks()
    getUserLights.mockReturnValue([])
    registerOver(mockControllerManager)
  })

  it('export: returns an error when the rig is not found', async () => {
    getDmxRig.mockReturnValue(null)
    const r = await getHandler(RIGS.EXPORT)(null, 'missing')
    expect(r).toEqual({ success: false, error: 'Rig not found.' })
    expect(mockShowSaveDialog).not.toHaveBeenCalled()
  })

  it('export: rejects an empty rig id', async () => {
    const r = await getHandler(RIGS.EXPORT)(null, '')
    expect(r).toMatchObject({ success: false })
    expect(getDmxRig).not.toHaveBeenCalled()
  })

  it('export: returns the cancel error when the save dialog is dismissed', async () => {
    getDmxRig.mockReturnValue(exampleRig)
    mockShowSaveDialog.mockResolvedValue({ canceled: true })
    const r = await getHandler(RIGS.EXPORT)(null, 'r1')
    expect(r).toEqual({ success: false, error: 'User cancelled export.', cancelled: true })
    expect(mockWriteFile).not.toHaveBeenCalled()
  })

  it('import-pick: returns the parsed rig + templates without committing', async () => {
    const template = {
      id: 't1',
      position: 0,
      fixture: 'rgb',
      label: 'RGB',
      name: 'RGB',
      isStrobeEnabled: false,
      channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 },
    }
    const file = {
      formatVersion: 1,
      type: 'photonics-rig',
      rig: exampleRig,
      templates: [template],
    }
    mockShowOpenDialog.mockResolvedValue({ canceled: false, filePaths: ['/in/rig.json'] })
    mockReadFile.mockResolvedValue(JSON.stringify(file))
    validateRig.mockReturnValue({ ok: true, value: exampleRig as never })

    const r = await getHandler(RIGS.IMPORT_PICK)(null, undefined)

    expect(r).toEqual({
      success: true,
      sourceBasename: 'rig.json',
      rig: exampleRig,
      templates: [template],
      repairs: [],
    })
    expect(saveUserLights).not.toHaveBeenCalled()
  })

  it('import-pick: returns the cancel error when dismissed', async () => {
    mockShowOpenDialog.mockResolvedValue({ canceled: true, filePaths: [] })
    const r = await getHandler(RIGS.IMPORT_PICK)(null, undefined)
    expect(r).toEqual({ success: false, error: 'User cancelled import.', cancelled: true })
  })

  it('import-pick: refuses a file far larger than any rig export without reading it', async () => {
    mockShowOpenDialog.mockResolvedValue({ canceled: false, filePaths: ['/in/rig.json'] })
    mockStat.mockResolvedValueOnce({ size: 20 * 1024 * 1024 })

    const r = await getHandler(RIGS.IMPORT_PICK)(null, undefined)

    expect(r).toEqual({ success: false, error: 'That file is too large to be a rig export.' })
    expect(mockReadFile).not.toHaveBeenCalled()
  })

  it('import-pick: rejects malformed JSON', async () => {
    mockShowOpenDialog.mockResolvedValue({ canceled: false, filePaths: ['/in/rig.json'] })
    mockReadFile.mockResolvedValue('{ not json')
    const r = await getHandler(RIGS.IMPORT_PICK)(null, undefined)
    expect(r).toMatchObject({ success: false })
    expect(validateRig).not.toHaveBeenCalled()
  })

  it('import-pick: rejects a file that is not a rig export', async () => {
    mockShowOpenDialog.mockResolvedValue({ canceled: false, filePaths: ['/in/rig.json'] })
    mockReadFile.mockResolvedValue(JSON.stringify({ type: 'not-a-rig' }))
    const r = await getHandler(RIGS.IMPORT_PICK)(null, undefined)
    expect(r).toMatchObject({ success: false })
  })
})

describe('registerLightsRigsConfigHandlers (SAVE_DMX_RIG / DELETE_DMX_RIG over a real config)', () => {
  const rig = (active: boolean): DmxRig => ({
    id: 'r1',
    name: 'My Rig',
    active,
    config: {
      numLights: 0,
      lightLayout: { id: 'front', label: 'Front only' },
      strobeType: ConfigStrobeType.None,
      frontLights: [],
      backLights: [],
      strobeLights: [],
    },
  })

  let config: ConfigurationManager
  /** The stored rigs each restart starts from, as `id:active`. */
  let rigsAtRestart: string[][]

  async function configHolding(stored: DmxRig): Promise<void> {
    mockAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'photonics-rig-writes-'))
    config = new ConfigurationManager()
    await config.saveDmxRig(stored)
    jest.clearAllMocks()
    rigsAtRestart = []
    restartControllers.mockImplementation(async () => {
      rigsAtRestart.push(config.getDmxRigs().map((r) => `${r.id}:${r.active}`))
    })
    registerOver({ getConfig: () => config, restartControllers })
  }

  const save = (payload: DmxRig) => getHandler(CONFIG.SAVE_DMX_RIG)(null, payload)
  const remove = (id: string) => getHandler(CONFIG.DELETE_DMX_RIG)(null, id)

  beforeEach(() => {
    jest
      .mocked(validateDmxRigPayload)
      .mockImplementation(
        jest.requireActual<typeof import('../../ipc/inputValidation')>('../../ipc/inputValidation')
          .validateDmxRigPayload,
      )
  })

  afterEach(async () => {
    restartControllers.mockImplementation(async () => {})
    await config.settled()
    fs.rmSync(mockAppData, { recursive: true, force: true })
  })

  it('restarts for a delete issued while an activation of the same rig is still writing', async () => {
    await configHolding(rig(false))

    const results = await Promise.all([save(rig(true)), remove('r1')])

    expect(results).toEqual([{ success: true }, { success: true }])
    expect(config.getDmxRigs()).toEqual([])
    expect(restartControllers).toHaveBeenCalledTimes(2)
    expect(rigsAtRestart.at(-1)).toEqual([])
  })

  it('restarts for a deactivation issued while an activation of the same rig is queued', async () => {
    await configHolding(rig(false))

    await Promise.all([save(rig(true)), save(rig(false))])

    expect(config.getActiveRigs()).toEqual([])
    expect(restartControllers).toHaveBeenCalledTimes(2)
    expect(rigsAtRestart.at(-1)).toEqual(['r1:false'])
  })

  it('does not restart for an inactive rig saved with nothing else writing', async () => {
    await configHolding(rig(false))

    expect(await save({ ...rig(false), name: 'Renamed' })).toEqual({ success: true })

    expect(config.getDmxRig('r1')?.name).toBe('Renamed')
    expect(restartControllers).not.toHaveBeenCalled()
  })

  it('does not restart for an inactive rig deleted with nothing else writing', async () => {
    await configHolding(rig(false))

    expect(await remove('r1')).toEqual({ success: true })

    expect(config.getDmxRigs()).toEqual([])
    expect(restartControllers).not.toHaveBeenCalled()
  })

  it('restarts for an active rig deleted with nothing else writing', async () => {
    await configHolding(rig(true))

    await remove('r1')

    expect(restartControllers).toHaveBeenCalledTimes(1)
    expect(rigsAtRestart).toEqual([[]])
  })
})
