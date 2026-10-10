import * as nodePath from 'path'
import { ConfigurationManager } from '../ConfigurationManager'
import { ConfigStrobeType, FixtureTypes } from '../../../photonics-dmx/types'

const HISTORICAL = nodePath.join(__dirname, '../../../photonics-dmx/tests/historical')
const { readFileSync: readRealFile } = jest.requireActual<typeof import('fs')>('fs')

jest.mock('electron', () => ({
  app: {
    getPath: jest.fn(() => '/mock/app/data/path'),
  },
}))

jest.mock('fs', () => ({
  existsSync: jest.fn(),
  readFileSync: jest.fn(),
  writeFileSync: jest.fn(),
  mkdirSync: jest.fn(),
  renameSync: jest.fn(),
  lstatSync: jest.fn(() => ({ isSymbolicLink: () => false })),
  constants: jest.requireActual('fs').constants,
}))

jest.mock('fs/promises', () => ({
  writeFile: jest.fn().mockResolvedValue(undefined),
  rename: jest.fn().mockResolvedValue(undefined),
  unlink: jest.fn().mockResolvedValue(undefined),
  copyFile: jest.fn().mockResolvedValue(undefined),
  access: jest.fn().mockResolvedValue(undefined),
  open: jest.fn(() =>
    Promise.resolve({ sync: () => Promise.resolve(), close: () => Promise.resolve() }),
  ),
}))

import * as fs from 'fs'

const template = (fields: Record<string, unknown>): Record<string, unknown> => ({
  id: 'tpl-1',
  position: 0,
  fixture: FixtureTypes.RGB,
  label: 'RGB',
  name: 'RGB',
  isStrobeEnabled: false,
  channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 },
  ...fields,
})

const layoutWith = (frontLights: unknown[]) => ({
  numLights: frontLights.length,
  lightLayout: { id: 'front', label: 'Front only' },
  strobeType: ConfigStrobeType.None,
  frontLights,
  backLights: [],
  strobeLights: [],
})

/**
 * Boots a manager against the given stored files, with empty defaults for the rest. `lightsFile` is
 * the whole of lights.json, and `lights` the list inside an unversioned one. `rigsText` is the text
 * of dmxRigs.json.
 */
function boot(files: {
  lights?: unknown[]
  lightsFile?: unknown
  layoutLights?: unknown[]
  layout?: Record<string, unknown>
  rigsText?: string
}): ConfigurationManager {
  ;(fs.existsSync as jest.Mock).mockReturnValue(true)
  ;(fs.readFileSync as jest.Mock).mockImplementation((path: string) => {
    if (path.includes('prefs.json')) return JSON.stringify({ effectDebounce: 0 })
    if (path.includes('lights.json')) {
      return JSON.stringify(files.lightsFile ?? { lights: files.lights ?? [] })
    }
    if (path.includes('lightsLayout.json')) {
      return JSON.stringify({ ...layoutWith(files.layoutLights ?? []), ...files.layout })
    }
    if (path.includes('dmxRigs.json') && files.rigsText !== undefined) return files.rigsText
    return '{}'
  })
  return new ConfigurationManager()
}

const reportsFor = (cm: ConfigurationManager, fileName: string) =>
  cm.drainConfigCorruptRecovery().filter((r) => r.fileName === fileName)

describe('ConfigurationManager fixture loading', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('loads an RGB template missing blue with blue unassigned, and reports it', () => {
    const cm = boot({
      lights: [template({ channels: { masterDimmer: 1, red: 2, green: 3 } })],
    })

    expect(cm.getUserLights()[0].channels).toEqual({ masterDimmer: 1, red: 2, green: 3, blue: 0 })
    const reports = reportsFor(cm, 'lights.json')
    expect(reports).toEqual([
      expect.objectContaining({
        reason: 'repaired',
        message: expect.stringContaining('channels.blue'),
      }),
    ])
  })

  it('gives a strobe fixture with only a master dimmer an unassigned strobe channel', () => {
    const cm = boot({
      lights: [template({ fixture: FixtureTypes.STROBE, channels: { masterDimmer: 7 } })],
    })

    expect(cm.getUserLights()[0].channels).toEqual({ masterDimmer: 7, strobeChannel: 0 })
    expect(reportsFor(cm, 'lights.json')[0]?.message).toContain('channels.strobeChannel')
  })

  it('drops a channel the fixture type does not have', () => {
    const cm = boot({
      lights: [template({ channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, pan: 5 } })],
    })

    expect(cm.getUserLights()[0].channels).toEqual({ masterDimmer: 1, red: 2, green: 3, blue: 4 })
    expect(reportsFor(cm, 'lights.json')[0]?.message).toContain('channels.pan')
  })

  it('reports nothing for a template that is already sound', () => {
    const cm = boot({ lights: [template({})] })

    expect(cm.getUserLights()[0].channels).toEqual({ masterDimmer: 1, red: 2, green: 3, blue: 4 })
    expect(reportsFor(cm, 'lights.json')).toEqual([])
  })

  it('gives a template stored with a null id a new id, and reports it', () => {
    const cm = boot({ lights: [template({ id: null })] })

    expect(cm.getUserLights()[0].id).toEqual(expect.any(String))
    expect(cm.getUserLights()[0].id).not.toBe('')
    expect(reportsFor(cm, 'lights.json')).toEqual([
      expect.objectContaining({ reason: 'repaired', message: expect.stringContaining('[0].id') }),
    ])
  })

  it('gives a template stored with an empty id a new id, and reports it', () => {
    const cm = boot({ lights: [template({ id: '' })] })

    expect(cm.getUserLights()[0].id).toEqual(expect.any(String))
    expect(cm.getUserLights()[0].id).not.toBe('')
    expect(reportsFor(cm, 'lights.json')).toEqual([
      expect.objectContaining({ reason: 'repaired', message: expect.stringContaining('[0].id') }),
    ])
  })

  it('gives a template stored without an id a new id', () => {
    const { id: _id, ...stored } = template({})
    const cm = boot({ lights: [stored] })

    expect(cm.getUserLights()[0].id).toEqual(expect.any(String))
    expect(reportsFor(cm, 'lights.json')[0]?.message).toContain('[0].id')
  })

  it.each([
    ['an unversioned', [template({})]],
    ['a versioned', { version: 1, data: [template({})] }],
  ])('loads the templates from %s array', (_, lightsFile) => {
    const cm = boot({ lightsFile })

    expect(cm.getUserLights()).toEqual([expect.objectContaining({ id: 'tpl-1' })])
    const moved = (fs.renameSync as jest.Mock).mock.calls.some((c) =>
      String(c[0]).endsWith('lights.json'),
    )
    expect(moved).toBe(false)
    expect(reportsFor(cm, 'lights.json')).toEqual([])
  })

  it('holds a lights file in place when it names a fixture type this build lacks', () => {
    const cm = boot({ lights: [template({ fixture: 'fog-machine' })] })

    expect(cm.getUserLights()).toEqual([])
    const moved = (fs.renameSync as jest.Mock).mock.calls.some((c) =>
      String(c[0]).endsWith('lights.json'),
    )
    expect(moved).toBe(false)
    expect(reportsFor(cm, 'lights.json')).toEqual([
      expect.objectContaining({
        reason: 'newerVersion',
        leftInPlace: true,
        message: expect.stringContaining('fog-machine'),
      }),
    ])
  })

  it.each([
    ['no type', { fixture: undefined }],
    ['a null type', { fixture: null }],
    ['an empty type', { fixture: '' }],
  ])('sets a lights file holding a template with %s aside as corrupt', (_, fields) => {
    const cm = boot({ lights: [template(fields)] })

    expect(cm.getUserLights()).toEqual([])
    const moved = (fs.renameSync as jest.Mock).mock.calls.some((c) =>
      String(c[0]).endsWith('lights.json'),
    )
    expect(moved).toBe(true)
    expect(reportsFor(cm, 'lights.json')).toEqual([
      expect.objectContaining({ reason: 'schema', message: expect.stringContaining('fixture') }),
    ])
  })

  it('repairs a layout light stored without a channel map', () => {
    const { channels: _channels, ...light } = template({})
    const cm = boot({
      layoutLights: [{ ...light, fixtureId: 'tpl-1', group: 'front', mount: 'floor' }],
    })

    expect(cm.getLightingLayout().frontLights[0].channels).toEqual({
      masterDimmer: 0,
      red: 0,
      green: 0,
      blue: 0,
    })
    expect(reportsFor(cm, 'lightsLayout.json')[0]?.message).toContain('frontLights[0].channels')
  })

  it('gives each rig light stored without an id its own new id, and reports it', () => {
    const light = (fields: Record<string, unknown>) =>
      template({ fixtureId: 'tpl-1', group: 'front', mount: 'floor', ...fields })
    const cm = boot({ layoutLights: [light({ id: null }), light({ id: '' })] })

    const [first, second] = cm.getLightingLayout().frontLights
    expect(first.id).toEqual(expect.any(String))
    expect(second.id).toEqual(expect.any(String))
    expect(new Set([first.id, second.id, ''])).toHaveProperty('size', 3)
    expect(reportsFor(cm, 'lightsLayout.json')).toEqual([
      expect.objectContaining({
        reason: 'repaired',
        message: 'frontLights[0].id is missing, frontLights[1].id is missing',
      }),
    ])
  })

  it('gives a layout light stored without an id one new id in each list that holds it', () => {
    const light = template({ id: null, fixtureId: 'tpl-1', group: 'front', mount: 'floor' })
    const cm = boot({
      layoutLights: [light],
      layout: { strobeType: ConfigStrobeType.AllCapable, strobeLights: [light] },
    })

    const { frontLights, strobeLights } = cm.getLightingLayout()
    expect(frontLights[0].id).toEqual(expect.any(String))
    expect(strobeLights[0].id).toBe(frontLights[0].id)
  })

  it('gives a rig light stored without an id one new id in each list that holds it', () => {
    const light = (fields: Record<string, unknown>) =>
      template({ id: null, fixtureId: 'tpl-1', mount: 'floor', ...fields })
    const front = light({ group: 'front', position: 1 })
    const back = light({ group: 'back', position: 2 })
    const rigsText = JSON.stringify({
      version: 1,
      data: {
        rigs: [
          {
            id: 'rig-1',
            name: 'Rig 1',
            active: true,
            config: {
              ...layoutWith([front]),
              strobeType: ConfigStrobeType.AllCapable,
              backLights: [back],
              strobeLights: [front, back],
            },
          },
        ],
      },
    })
    const cm = boot({ rigsText, lights: [template({})] })

    const { frontLights, backLights, strobeLights } = cm.getDmxRigs()[0].config
    expect(strobeLights.map((l) => l.id)).toEqual([frontLights[0].id, backLights[0].id])
    expect(frontLights[0].id).not.toBe(backLights[0].id)
  })

  it('boots on the rigs file the strobe-None layout editor saved, and reports nothing', () => {
    const rigsText = readRealFile(nodePath.join(HISTORICAL, 'f3f851db', 'dmxRigs.json'), 'utf-8')
    const cm = boot({ rigsText, lights: [template({ id: 'tpl-rgb' })] })

    const [rig] = cm.getDmxRigs()
    expect(rig.config.frontLights).toHaveLength(6)
    for (const light of rig.config.frontLights) expect(light).not.toHaveProperty('strobeMode')
    expect(reportsFor(cm, 'dmxRigs.json')).toEqual([])
  })

  describe('a rig light stored as another fixture type than its template', () => {
    const at = 'rigs[0].config.strobeLights[0]'

    /** Boots on one rig whose strobe row holds a light of template tpl-1 stored as `stored`. */
    const bootRig = (tpl: Record<string, unknown>, stored: Record<string, unknown>) => {
      const light = { ...template({ id: 'l1', group: 'strobe', ...stored }), fixtureId: 'tpl-1' }
      const rig = {
        id: 'rig-1',
        name: 'Rig 1',
        active: true,
        config: { ...layoutWith([]), strobeLights: [light] },
      }
      return boot({ lights: [tpl], rigsText: JSON.stringify({ schemaVersion: 8, rigs: [rig] }) })
    }
    const rigReports = (cm: ConfigurationManager) =>
      reportsFor(cm, 'dmxRigs.json').map((r) => `${r.reason}: ${r.message}`)

    it('keeps the channels of its template type and reports the type it now has', () => {
      const cm = bootRig(template({}), {
        fixture: FixtureTypes.STROBE,
        channels: { masterDimmer: 31, red: 32, green: 33, blue: 34 },
      })

      expect(cm.getDmxRigs()[0].config.strobeLights[0]).toMatchObject({
        fixture: FixtureTypes.RGB,
        channels: { masterDimmer: 31, red: 32, green: 33, blue: 34 },
      })
      expect(rigReports(cm)).toEqual([
        `repaired: ${at}.fixture 'strobe' is now its template's 'rgb'`,
      ])
    })

    it('drops the channels its template type does not have', () => {
      const cm = bootRig(
        template({ fixture: FixtureTypes.STROBE, channels: { masterDimmer: 1, strobeChannel: 2 } }),
        { fixture: FixtureTypes.RGB, channels: { masterDimmer: 31, red: 32, green: 33, blue: 34 } },
      )

      expect(cm.getDmxRigs()[0].config.strobeLights[0]).toMatchObject({
        fixture: FixtureTypes.STROBE,
        channels: { masterDimmer: 31, strobeChannel: 32 },
      })
      const dropped = ['red', 'green', 'blue'].map(
        (key) => `${at}.channels.${key} is not a channel of a strobe fixture`,
      )
      expect(rigReports(cm)).toEqual([
        `repaired: ${at}.fixture 'rgb' is now its template's 'strobe', ${at}.channels.strobeChannel is missing`,
        `keysDropped: ${dropped.join(', ')}`,
      ])
    })
  })

  it('reports a dropped key apart from a value put back to its default', () => {
    const cm = boot({
      layoutLights: [
        ...Array.from({ length: 6 }, (_, i) =>
          template({ id: `l${i}`, fixtureId: 'tpl-1', group: 'front', mount: 'floor', spin: 1 }),
        ),
        template({
          id: 'l6',
          fixtureId: 'tpl-1',
          group: 'front',
          mount: 'floor',
          channels: { masterDimmer: 1, red: 2, green: 700, blue: 4 },
        }),
      ],
    })

    expect(reportsFor(cm, 'lightsLayout.json')).toEqual([
      expect.objectContaining({
        reason: 'repaired',
        message: 'frontLights[6].channels.green must be an integer DMX channel between 0 and 512',
      }),
      expect.objectContaining({
        reason: 'keysDropped',
        message: expect.stringContaining('frontLights[0].spin'),
      }),
    ])
  })

  it('reports only the set-aside when a repaired file then fails its check', () => {
    const cm = boot({
      layout: { strobeType: 'Strobe' },
      layoutLights: [
        template({ fixtureId: 'tpl-1', group: 'front', mount: 'floor', channels: { red: 2 } }),
      ],
    })

    expect(reportsFor(cm, 'lightsLayout.json')).toEqual([
      expect.objectContaining({ reason: 'schema' }),
    ])
  })
})
