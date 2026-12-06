import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { dialog } from 'electron'
import { readFile } from 'fs/promises'
import { RIGS } from '../../../shared/ipcChannels'
import { registerLightsRigsConfigHandlers } from '../../ipc/config/lights-rigs-handlers'
import { isNativeDialogOpen } from '../../nativeDialogs'
import { calledFromRenderer } from '../helpers/rendererEvent'
import { CURRENT_RIGS_SCHEMA_VERSION } from '../../../photonics-dmx/helpers/lightingConfigMigration'

jest.mock('electron', () => ({
  ipcMain: { handle: jest.fn(), on: jest.fn() },
  dialog: { showSaveDialog: jest.fn(), showOpenDialog: jest.fn() },
}))

jest.mock('fs/promises', () => ({
  writeFile: jest.fn(),
  readFile: jest.fn(),
  stat: jest.fn(() => Promise.resolve({ size: 2048 })),
}))

type AsyncMock = jest.Mock<(...args: unknown[]) => Promise<unknown>>
const mockShowOpenDialog = dialog.showOpenDialog as unknown as AsyncMock
const mockReadFile = readFile as unknown as AsyncMock

const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>()
const ipcMain = {
  handle: (channel: string, handler: (...args: unknown[]) => Promise<unknown>) =>
    handlers.set(channel, calledFromRenderer(handler)),
  on: jest.fn(),
}

const rigLight = {
  id: 'l1',
  fixtureId: 't1',
  position: 1,
  fixture: 'rgb',
  label: 'RGB',
  name: 'RGB',
  isStrobeEnabled: false,
  group: 'front',
  mount: 'floor',
  channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 },
}

const rigFile = (templates: unknown[]) => ({
  formatVersion: 1,
  type: 'photonics-rig',
  rig: {
    id: 'r1',
    name: 'My Rig',
    active: true,
    config: {
      numLights: 1,
      lightLayout: { id: 'front', label: 'Front only' },
      strobeType: 'None',
      frontLights: [rigLight],
      backLights: [],
      strobeLights: [],
    },
  },
  templates,
})

const TEMPLATE_STROBE_VALUES = { slow: 64, medium: 128, fast: 192, fastest: 255 }

const strobeTemplate = {
  id: 't1',
  position: 0,
  fixture: 'rgb',
  label: 'RGB',
  name: 'RGB',
  isStrobeEnabled: false,
  channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, strobeChannel: 5 },
  strobeValues: TEMPLATE_STROBE_VALUES,
}

/** A file whose one light names {@link strobeTemplate} and carries `strobeValues`. */
const strobeRigFile = (strobeValues: unknown, stamp: Record<string, unknown> = {}) => {
  const file = rigFile([strobeTemplate])
  const light = {
    ...rigLight,
    isStrobeEnabled: true,
    channels: strobeTemplate.channels,
    strobeValues,
  }
  return {
    ...file,
    ...stamp,
    rig: { ...file.rig, config: { ...file.rig.config, frontLights: [light] } },
  }
}

/** The path to the strobe values of an import result's first front light. */
const FRONT_LIGHT_STROBE_VALUES = 'rig.config.frontLights.0.strobeValues'

async function importFile(file: unknown): Promise<Record<string, unknown>> {
  mockShowOpenDialog.mockResolvedValue({ canceled: false, filePaths: ['/in/rig.json'] })
  mockReadFile.mockResolvedValue(JSON.stringify(file))
  const handler = handlers.get(RIGS.IMPORT_PICK)
  if (!handler) throw new Error('import handler not registered')
  return (await handler(null, undefined)) as Record<string, unknown>
}

describe('rig import', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    handlers.clear()
    registerLightsRigsConfigHandlers(ipcMain as never, {} as never)
  })

  it('counts the file picker as a dialog the app has open while it is up', async () => {
    let openDuringPick = false
    mockShowOpenDialog.mockImplementation(async () => {
      openDuringPick = isNativeDialogOpen()
      return { canceled: true, filePaths: [] }
    })

    await handlers.get(RIGS.IMPORT_PICK)?.(null, undefined)

    expect(openDuringPick).toBe(true)
    expect(isNativeDialogOpen()).toBe(false)
  })

  it('repairs a template stored without a channel map', async () => {
    const result = await importFile(
      rigFile([
        {
          id: 't1',
          position: 0,
          fixture: 'rgb',
          label: 'RGB',
          name: 'RGB',
          isStrobeEnabled: false,
        },
      ]),
    )

    expect(result.success).toBe(true)
    expect(result.templates).toEqual([
      expect.objectContaining({
        id: 't1',
        channels: { masterDimmer: 0, red: 0, green: 0, blue: 0 },
      }),
    ])
    expect(result.repairs).toEqual([expect.stringContaining('templates[0].channels')])
  })

  it('upgrades a template of a retired fixture type', async () => {
    const result = await importFile(
      rigFile([
        {
          id: 't1',
          position: 0,
          fixture: 'rgbw',
          label: 'RGBW',
          name: 'RGBW',
          isStrobeEnabled: false,
          channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, white: 5 },
        },
      ]),
    )

    expect(result.success).toBe(true)
    expect(result.templates).toEqual([
      expect.objectContaining({
        fixture: 'rgb',
        extraChannels: [{ type: 'white', channel: 5 }],
      }),
    ])
    expect(result.repairs).toEqual([])
  })

  it("drops the copy of its template's strobe values an older build kept on a rig light", async () => {
    const result = await importFile(strobeRigFile({ ...TEMPLATE_STROBE_VALUES }))

    expect(result.success).toBe(true)
    expect(result).toHaveProperty('rig.config.frontLights.0.fixtureId', 't1')
    expect(result).not.toHaveProperty(FRONT_LIGHT_STROBE_VALUES)
  })

  it("keeps an older build's rig light strobe values that differ from its template's", async () => {
    const own = { ...TEMPLATE_STROBE_VALUES, slow: 90 }

    const result = await importFile(strobeRigFile(own))

    expect(result).toHaveProperty(FRONT_LIGHT_STROBE_VALUES, own)
  })

  it("keeps strobe values set on a light to its template's in a file stamped with the rig schema", async () => {
    const stamp = { rigsSchemaVersion: CURRENT_RIGS_SCHEMA_VERSION }

    const result = await importFile(strobeRigFile({ ...TEMPLATE_STROBE_VALUES }, stamp))

    expect(result).toHaveProperty(FRONT_LIGHT_STROBE_VALUES, TEMPLATE_STROBE_VALUES)
  })

  it('refuses a template whose fixture type no build wrote', async () => {
    const result = await importFile(
      rigFile([
        {
          id: 't1',
          position: 0,
          fixture: 'fog-machine',
          label: 'L',
          name: 'L',
          isStrobeEnabled: false,
          channels: { masterDimmer: 1 },
        },
      ]),
    )

    expect(result).toEqual({ success: false, error: expect.stringContaining('fog-machine') })
  })
})
