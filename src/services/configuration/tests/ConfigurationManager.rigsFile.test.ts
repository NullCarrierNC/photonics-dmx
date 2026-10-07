import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

const mockGetPath = jest.fn()
jest.mock('electron', () => ({
  app: { getPath: (n: string) => mockGetPath(n) },
}))

// A launch's move-aside of a corrupt file is refused the way a lock held past the retries refuses
// it, while the tests that need it are building the manager.
jest.mock('fs', () => {
  const actual = jest.requireActual('fs')
  return {
    ...actual,
    renameSync: jest.fn((from: string, to: string) => actual.renameSync(from, to)),
  }
})

jest.mock('fs/promises', () => {
  const actual = jest.requireActual<typeof import('fs/promises')>('fs/promises')
  return { ...actual, rename: jest.fn(actual.rename) }
})

import * as fsPromises from 'fs/promises'
import { ConfigurationManager } from '../ConfigurationManager'
import { CURRENT_RIGS_SCHEMA_VERSION } from '../../../photonics-dmx/helpers/lightingConfigMigration'

const HISTORICAL = path.join(__dirname, '../../../photonics-dmx/tests/historical')
const V042 = path.join(HISTORICAL, 'v0.4.2')

const renameSyncMock = jest.mocked(fs.renameSync)
const realRenameSync = jest.requireActual<typeof fs>('fs').renameSync
const renameMock = jest.mocked(fsPromises.rename)
const realRename = jest.requireActual<typeof import('fs/promises')>('fs/promises').rename

/** Lands the first write to `name`, then fails every later one as a process stopped would. */
function stopAfterFirstWriteTo(name: string): void {
  let landed = 0
  renameMock.mockImplementation(async (from, to) => {
    if (path.basename(String(to)) === name && landed++ > 0) {
      throw Object.assign(new Error('EIO: process stopped'), { code: 'EIO' })
    }
    return realRename(from, to)
  })
}

const createdDirs: string[] = []

function freshConfigDir(): string {
  const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'photonics-rigs-file-'))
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

const rigsPath = (dir: string): string => path.join(dir, 'dmxRigs.json')

const backupsOf = (dir: string): string[] =>
  fs.readdirSync(dir).filter((f) => f.startsWith('dmxRigs.corrupt-'))

function copyV042(dir: string, files: string[]): void {
  for (const file of files) fs.copyFileSync(path.join(V042, file), path.join(dir, file))
}

function launchWithMoveAsideRefused(): ConfigurationManager {
  renameSyncMock.mockImplementation(() => {
    throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' })
  })
  try {
    return new ConfigurationManager()
  } finally {
    renameSyncMock.mockImplementation((from, to) => realRenameSync(from, to))
  }
}

afterAll(() => {
  for (const d of createdDirs) fs.rmSync(d, { recursive: true, force: true })
})

describe('the legacy lightsLayout.json at launch', () => {
  it('builds no rig from it once dmxRigs.json has been written with no rigs', async () => {
    const dir = freshConfigDir()
    copyV042(dir, ['lightsLayout.json'])
    const rigsText = JSON.stringify({
      version: 1,
      data: { rigs: [], schemaVersion: CURRENT_RIGS_SCHEMA_VERSION },
    })
    fs.writeFileSync(rigsPath(dir), rigsText)

    const cm = new ConfigurationManager()
    await settle()

    expect(cm.getDmxRigs()).toEqual([])
    expect(fs.readFileSync(rigsPath(dir), 'utf8')).toBe(rigsText)
  })

  it('gives back no rig at the next launch once every rig is deleted', async () => {
    const dir = freshConfigDir()
    copyV042(dir, ['dmxRigs.json', 'lights.json', 'lightsLayout.json', 'prefs.json'])
    const first = new ConfigurationManager()
    const rigs = first.getDmxRigs()
    expect(rigs.map((rig) => rig.name)).toEqual(['Stage'])
    for (const rig of rigs) await first.deleteDmxRig(rig.id)
    await settle()

    const next = new ConfigurationManager()

    expect(next.getDmxRigs()).toEqual([])
    expect(next.getActiveRigs()).toEqual([])
  })

  it('builds no rig from it when dmxRigs.json is corrupt and moved aside', async () => {
    const dir = freshConfigDir()
    copyV042(dir, ['lightsLayout.json'])
    fs.writeFileSync(rigsPath(dir), '{ "version": 1, "data": { not json')

    const cm = new ConfigurationManager()
    await settle()

    expect(cm.getDmxRigs()).toEqual([])
    expect(backupsOf(dir)).toHaveLength(1)
  })

  it('builds no rig from it when a corrupt dmxRigs.json is left in place', () => {
    const dir = freshConfigDir()
    copyV042(dir, ['lightsLayout.json'])
    fs.writeFileSync(rigsPath(dir), '{ "version": 1, "data": { not json')

    const cm = launchWithMoveAsideRefused()

    expect(cm.getDmxRigs()).toEqual([])
  })

  it('builds the first rig on two rows from the front-back layout of a build before rigs', async () => {
    const dir = freshConfigDir()
    for (const file of ['lights.json', 'lightsLayout.json']) {
      fs.copyFileSync(path.join(HISTORICAL, 'v0.0.35-Alpha3', file), path.join(dir, file))
    }

    const cm = new ConfigurationManager()
    await settle()

    const stored = JSON.parse(fs.readFileSync(rigsPath(dir), 'utf8')).data
    expect(cm.getDmxRigs().map((rig) => rig.config.lightLayout.id)).toEqual(['two-rows'])
    expect(stored.schemaVersion).toBe(CURRENT_RIGS_SCHEMA_VERSION)
    expect(stored.rigs[0].config.lightLayout.id).toBe('two-rows')
  })
})

describe('the first launch after a build before rigs', () => {
  afterEach(() => {
    jest.restoreAllMocks()
    renameMock.mockImplementation(realRename)
  })

  it('keeps the first rig when the launch stops after one rigs write lands', async () => {
    const dir = freshConfigDir()
    copyV042(dir, ['lights.json', 'lightsLayout.json', 'prefs.json'])
    jest.spyOn(console, 'error').mockImplementation(() => {})
    stopAfterFirstWriteTo('dmxRigs.json')
    await new ConfigurationManager().settled()
    renameMock.mockImplementation(realRename)

    const next = new ConfigurationManager()

    expect(next.getDmxRigs()).toHaveLength(1)
  })

  it('writes no rigs file for an install with no layout to bring forward', async () => {
    const dir = freshConfigDir()

    await new ConfigurationManager().settled()

    expect(fs.existsSync(rigsPath(dir))).toBe(false)
  })
})

describe('a corrupt dmxRigs.json left in place at launch', () => {
  const CORRUPT = '{ "version": 1, "data": { not json'

  it('stays in place through the launch', async () => {
    const dir = freshConfigDir()
    fs.writeFileSync(rigsPath(dir), CORRUPT)

    const cm = launchWithMoveAsideRefused()
    await settle()

    const [event] = cm.drainConfigCorruptRecovery().filter((e) => e.fileName === 'dmxRigs.json')
    expect(event).toMatchObject({ reason: 'parse', leftInPlace: true })
    expect(fs.readFileSync(rigsPath(dir), 'utf8')).toBe(CORRUPT)
    expect(backupsOf(dir)).toEqual([])
  })

  it('is moved aside by the next rig save', async () => {
    const dir = freshConfigDir()
    fs.writeFileSync(rigsPath(dir), CORRUPT)
    const cm = launchWithMoveAsideRefused()

    await cm.deleteDmxRig('no-such-rig')

    const backups = backupsOf(dir)
    expect(backups).toHaveLength(1)
    expect(fs.readFileSync(path.join(dir, backups[0]), 'utf8')).toBe(CORRUPT)
  })
})

describe('a dmxRigs.json from a newer rigs schema', () => {
  const NEWER_SCHEMA = CURRENT_RIGS_SCHEMA_VERSION + 1

  function newerRigsText(): string {
    const [stage] = JSON.parse(fs.readFileSync(path.join(V042, 'dmxRigs.json'), 'utf8')).data.rigs
    stage.config.frontLights[0].futureField = { beamAngle: 12 }
    return JSON.stringify({ version: 1, data: { schemaVersion: NEWER_SCHEMA, rigs: [stage] } })
  }

  it('uses its rigs and saves nothing over it', async () => {
    const dir = freshConfigDir()
    copyV042(dir, ['lights.json'])
    const text = newerRigsText()
    fs.writeFileSync(rigsPath(dir), text)

    const cm = new ConfigurationManager()
    await settle()

    expect(cm.getDmxRigs().map((rig) => rig.name)).toEqual(['Stage'])
    expect(fs.readFileSync(rigsPath(dir), 'utf8')).toBe(text)
    expect(cm.drainConfigCorruptRecovery()).toContainEqual(
      expect.objectContaining({ fileName: 'dmxRigs.json', reason: 'newerVersion' }),
    )
  })

  it('runs on no rigs and keeps the file when it holds a fixture type this build lacks', async () => {
    const dir = freshConfigDir()
    const rigs = JSON.parse(newerRigsText())
    rigs.data.rigs[0].config.frontLights[0].fixture = 'future-type'
    const text = JSON.stringify(rigs)
    fs.writeFileSync(rigsPath(dir), text)

    const cm = new ConfigurationManager()
    await settle()

    expect(cm.getDmxRigs()).toEqual([])
    expect(fs.readFileSync(rigsPath(dir), 'utf8')).toBe(text)
    expect(backupsOf(dir)).toEqual([])
  })

  it('refuses a rig save and keeps the file as the newer build wrote it', async () => {
    const dir = freshConfigDir()
    copyV042(dir, ['lights.json'])
    const text = newerRigsText()
    fs.writeFileSync(rigsPath(dir), text)
    const cm = new ConfigurationManager()

    await expect(cm.deleteDmxRig(cm.getDmxRigs()[0].id)).rejects.toThrow(/newer version/)

    expect(cm.getDmxRigs()).toHaveLength(1)
    expect(fs.readFileSync(rigsPath(dir), 'utf8')).toBe(text)
  })
})
