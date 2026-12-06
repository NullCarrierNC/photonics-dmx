import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

const mockGetPath = jest.fn()
jest.mock('electron', () => ({
  app: { getPath: (n: string) => mockGetPath(n) },
}))

import { ConfigurationManager } from '../ConfigurationManager'
import { FIXTURE_FILES_SCHEMA_VERSION } from '../fixtureLoading'
import { FixtureTypes } from '../../../photonics-dmx/types'
import { CURRENT_RIGS_SCHEMA_VERSION } from '../../../photonics-dmx/helpers/lightingConfigMigration'

const V042 = path.join(__dirname, '../../../photonics-dmx/tests/historical/v0.4.2')
const NEWER_SCHEMA = FIXTURE_FILES_SCHEMA_VERSION + 1

const createdDirs: string[] = []

function freshConfigDir(): string {
  const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'photonics-newer-fixtures-'))
  createdDirs.push(appData)
  mockGetPath.mockImplementation((name: string) => (name === 'appData' ? appData : os.tmpdir()))
  const dir = path.join(appData, 'Photonics.rocks')
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

/** Gives the writes a launch queues time to land. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 10))
}

/**
 * A corpus file's envelope with its data stamped by a newer schema and the first fixture of `list`
 * changed by `edit`.
 */
function newerText(
  file: string,
  list: 'lights' | 'frontLights',
  edit: (light: Record<string, unknown>) => void,
): string {
  const stored = JSON.parse(fs.readFileSync(path.join(V042, file), 'utf8'))
  edit(stored.data[list][0])
  return JSON.stringify({ version: 1, data: { ...stored.data, schemaVersion: NEWER_SCHEMA } })
}

/**
 * A corpus file as its build wrote it, unstamped, with the first fixture of `list` a type this
 * build lacks.
 */
function unstampedText(file: string, list: 'lights' | 'frontLights'): string {
  const stored = JSON.parse(fs.readFileSync(path.join(V042, file), 'utf8'))
  stored.data[list][0].fixture = 'rgbwa'
  return JSON.stringify(stored)
}

const storedData = (dir: string, file: string): Record<string, unknown> =>
  JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')).data

const setAside = (dir: string): string[] =>
  fs.readdirSync(dir).filter((f) => f.includes('.corrupt-'))

afterAll(() => {
  for (const d of createdDirs) fs.rmSync(d, { recursive: true, force: true })
})

describe('a lights.json from a newer schema', () => {
  it('keeps the file in place and runs on no templates when one is a fixture type this build lacks', async () => {
    const dir = freshConfigDir()
    const text = newerText('lights.json', 'lights', (light) => {
      light.fixture = 'rgbwa'
    })
    fs.writeFileSync(path.join(dir, 'lights.json'), text)

    const cm = new ConfigurationManager()
    await settle()

    expect(cm.getUserLights()).toEqual([])
    expect(fs.readFileSync(path.join(dir, 'lights.json'), 'utf8')).toBe(text)
    expect(setAside(dir)).toEqual([])
    expect(cm.drainConfigCorruptRecovery()).toContainEqual(
      expect.objectContaining({
        fileName: 'lights.json',
        reason: 'newerVersion',
        leftInPlace: true,
      }),
    )
  })

  it('uses its templates, keeps a field this build gives no meaning to, and refuses a save', async () => {
    const dir = freshConfigDir()
    const text = newerText('lights.json', 'lights', (light) => {
      light.futureField = { beamAngle: 12 }
    })
    fs.writeFileSync(path.join(dir, 'lights.json'), text)

    const cm = new ConfigurationManager()
    await settle()

    expect(cm.getUserLights().map((light) => light.name)).toEqual(['PAR', 'Spot', 'Strobe'])
    await expect(cm.saveUserLights([])).rejects.toThrow(/newer version/)
    expect(fs.readFileSync(path.join(dir, 'lights.json'), 'utf8')).toBe(text)
    expect(cm.drainConfigCorruptRecovery()).toContainEqual(
      expect.objectContaining({ fileName: 'lights.json', reason: 'newerVersion' }),
    )
  })
})

describe("a lights.json from this build's schema", () => {
  it('uses its templates with their dimmer channels and takes a save', async () => {
    const dir = freshConfigDir()
    const stored = JSON.parse(fs.readFileSync(path.join(V042, 'lights.json'), 'utf8'))
    stored.data.lights[0].extraChannels = [{ type: 'dimmer', channel: 5 }]
    const text = JSON.stringify({
      version: 1,
      data: { ...stored.data, schemaVersion: FIXTURE_FILES_SCHEMA_VERSION },
    })
    fs.writeFileSync(path.join(dir, 'lights.json'), text)

    const cm = new ConfigurationManager()
    await settle()

    expect(cm.getUserLights()[0]!.extraChannels).toEqual([{ type: 'dimmer', channel: 5 }])
    expect(cm.drainConfigCorruptRecovery()).toEqual([])
    await cm.saveUserLights(cm.getUserLights())
    const saved = storedData(dir, 'lights.json') as { lights: Array<Record<string, unknown>> }
    expect(saved.lights[0]!.extraChannels).toEqual([{ type: 'dimmer', channel: 5 }])
  })
})

describe('a lightsLayout.json from a newer schema', () => {
  /** Launches on a layout `text` and no rigs file, and what the launch reported about the layout. */
  async function launchOnLayout(dir: string, text: string) {
    fs.writeFileSync(path.join(dir, 'lightsLayout.json'), text)
    const cm = new ConfigurationManager()
    await settle()
    const reports = cm
      .drainConfigCorruptRecovery()
      .filter((r) => r.fileName === 'lightsLayout.json')
    return { cm, reports }
  }

  it('builds the first rig from it when a light carries a field this build gives no meaning to', async () => {
    const dir = freshConfigDir()
    const text = newerText('lightsLayout.json', 'frontLights', (light) => {
      light.futureField = { beamAngle: 12 }
    })

    const { cm, reports } = await launchOnLayout(dir, text)

    expect(cm.getDmxRigs()).toHaveLength(1)
    expect(fs.readFileSync(path.join(dir, 'lightsLayout.json'), 'utf8')).toBe(text)
    expect(setAside(dir)).toEqual([])
    expect(reports).toEqual([])
  })

  it.each([
    [
      'stamped',
      () =>
        newerText('lightsLayout.json', 'frontLights', (light) => {
          light.fixture = 'rgbwa'
        }),
    ],
    ['unstamped', () => unstampedText('lightsLayout.json', 'frontLights')],
  ])('builds no rig from a %s one holding a fixture type this build lacks', async (_, textOf) => {
    const dir = freshConfigDir()
    const text = textOf()

    const { cm, reports } = await launchOnLayout(dir, text)

    expect(cm.getDmxRigs()).toEqual([])
    expect(fs.readFileSync(path.join(dir, 'lightsLayout.json'), 'utf8')).toBe(text)
    expect(setAside(dir)).toEqual([])
    expect(reports).toEqual([])
  })
})

describe('a dmxRigs.json from a newer fixture schema', () => {
  /** The corpus rigs at this build's rigs schema, with a rig light field from a newer one. */
  function newerRigsText(): string {
    const stored = JSON.parse(fs.readFileSync(path.join(V042, 'dmxRigs.json'), 'utf8'))
    stored.data.rigs[0].config.frontLights[0].futurePerLightTrim = 0.8
    return JSON.stringify({
      version: 1,
      data: {
        ...stored.data,
        schemaVersion: CURRENT_RIGS_SCHEMA_VERSION,
        fixtureSchemaVersion: NEWER_SCHEMA,
      },
    })
  }

  it('keeps the rigs file in place when a rig light carries a field from a newer fixture schema', async () => {
    const dir = freshConfigDir()
    fs.copyFileSync(path.join(V042, 'lights.json'), path.join(dir, 'lights.json'))
    const text = newerRigsText()
    fs.writeFileSync(path.join(dir, 'dmxRigs.json'), text)

    const cm = new ConfigurationManager()
    await settle()

    expect(cm.getDmxRigs()).toHaveLength(1)
    expect(fs.readFileSync(path.join(dir, 'dmxRigs.json'), 'utf8')).toBe(text)
    expect(cm.drainConfigCorruptRecovery()).toContainEqual(
      expect.objectContaining({ fileName: 'dmxRigs.json', reason: 'newerVersion' }),
    )
  })

  it('refuses a rig save and keeps the file as the newer build wrote it', async () => {
    const dir = freshConfigDir()
    fs.copyFileSync(path.join(V042, 'lights.json'), path.join(dir, 'lights.json'))
    const text = newerRigsText()
    fs.writeFileSync(path.join(dir, 'dmxRigs.json'), text)
    const cm = new ConfigurationManager()
    const [rig] = cm.getDmxRigs()

    await expect(cm.saveDmxRig({ ...rig, name: 'Renamed' })).rejects.toThrow(/newer version/)

    expect(fs.readFileSync(path.join(dir, 'dmxRigs.json'), 'utf8')).toBe(text)
  })
})

describe('an unstamped file holding a fixture type this build lacks', () => {
  it('keeps lights.json under its own name and reports it as a newer version file', async () => {
    const dir = freshConfigDir()
    const text = unstampedText('lights.json', 'lights')
    fs.writeFileSync(path.join(dir, 'lights.json'), text)

    const cm = new ConfigurationManager()
    await settle()

    expect(fs.readFileSync(path.join(dir, 'lights.json'), 'utf8')).toBe(text)
    expect(setAside(dir)).toEqual([])
    expect(cm.getUserLights()).toEqual([])
    expect(cm.drainConfigCorruptRecovery()).toContainEqual(
      expect.objectContaining({
        fileName: 'lights.json',
        reason: 'newerVersion',
        leftInPlace: true,
        message: expect.stringMatching(/newer version of Photonics.*'rgbwa'/),
      }),
    )
    await expect(cm.saveUserLights([])).rejects.toThrow(/newer version/)
    expect(fs.readFileSync(path.join(dir, 'lights.json'), 'utf8')).toBe(text)
  })

  it('keeps the rigs file in place when one of its lights is that fixture type', async () => {
    const dir = freshConfigDir()
    fs.writeFileSync(path.join(dir, 'lights.json'), unstampedText('lights.json', 'lights'))
    const rigs = JSON.parse(fs.readFileSync(path.join(V042, 'dmxRigs.json'), 'utf8'))
    rigs.data.rigs[0].config.frontLights[0].fixture = 'rgbwa'
    const rigsText = JSON.stringify(rigs)
    fs.writeFileSync(path.join(dir, 'dmxRigs.json'), rigsText)

    const cm = new ConfigurationManager()
    await settle()

    expect(fs.readFileSync(path.join(dir, 'dmxRigs.json'), 'utf8')).toBe(rigsText)
    expect(setAside(dir)).toEqual([])
    expect(cm.drainConfigCorruptRecovery()).toContainEqual(
      expect.objectContaining({ fileName: 'dmxRigs.json', reason: 'newerVersion' }),
    )
  })
})

describe('the fixture files this build writes', () => {
  it('stamp lights.json with the fixture files schema, from the first launch and after a save', async () => {
    const dir = freshConfigDir()

    const cm = new ConfigurationManager()
    await settle()

    expect(storedData(dir, 'lights.json').schemaVersion).toBe(FIXTURE_FILES_SCHEMA_VERSION)

    await cm.saveUserLights([])

    expect(storedData(dir, 'lights.json').schemaVersion).toBe(FIXTURE_FILES_SCHEMA_VERSION)
  })

  it('stamp the rigs file with the fixture files schema beside its own', async () => {
    const dir = freshConfigDir()
    fs.copyFileSync(path.join(V042, 'lights.json'), path.join(dir, 'lights.json'))
    fs.copyFileSync(path.join(V042, 'dmxRigs.json'), path.join(dir, 'dmxRigs.json'))

    const cm = new ConfigurationManager()
    await settle()
    const [rig] = cm.getDmxRigs()
    await cm.saveDmxRig({ ...rig, name: 'Renamed' })

    expect(storedData(dir, 'dmxRigs.json')).toMatchObject({
      schemaVersion: CURRENT_RIGS_SCHEMA_VERSION,
      fixtureSchemaVersion: FIXTURE_FILES_SCHEMA_VERSION,
    })
  })

  // A schema's list is fixed once a build writes it. A new fixture type takes a new schema and
  // its own list here.
  const FIXTURE_TYPES_BY_SCHEMA: Record<number, readonly string[]> = {
    1: ['rgb', 'rgb/mh', 'strobe'],
    2: ['rgb', 'rgb/mh', 'single', 'strobe'],
    3: ['custom', 'rgb', 'rgb/mh', 'single', 'strobe'],
  }

  it('stamp the schema whose recorded fixture types are the ones this build has', () => {
    expect(Object.values(FixtureTypes).sort()).toEqual(
      FIXTURE_TYPES_BY_SCHEMA[FIXTURE_FILES_SCHEMA_VERSION],
    )
  })
})
