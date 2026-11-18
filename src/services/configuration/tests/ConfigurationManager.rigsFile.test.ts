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
import { ConfigStrobeType, type DmxRig } from '../../../photonics-dmx/types'

const HISTORICAL = path.join(__dirname, '../../../photonics-dmx/tests/historical')
const V042 = path.join(HISTORICAL, 'v0.4.2')
const V070 = path.join(HISTORICAL, 'v0.7.0-alpha.7')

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

const layoutPath = (dir: string): string => path.join(dir, 'lightsLayout.json')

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

  it('leaves it as it is and reports nothing once dmxRigs.json exists', async () => {
    const dir = freshConfigDir()
    copyV042(dir, ['dmxRigs.json', 'lights.json', 'lightsLayout.json', 'prefs.json'])
    const layoutText = fs.readFileSync(layoutPath(dir), 'utf8')

    const cm = new ConfigurationManager()
    await cm.settled()

    expect(cm.drainConfigCorruptRecovery().map((event) => event.fileName)).not.toContain(
      'lightsLayout.json',
    )
    expect(fs.readFileSync(layoutPath(dir), 'utf8')).toBe(layoutText)
  })

  it('builds the first rig from a layout it repairs, leaving the file as it is unreported', async () => {
    const dir = freshConfigDir()
    copyV042(dir, ['lights.json', 'lightsLayout.json', 'prefs.json'])
    const layoutText = fs.readFileSync(layoutPath(dir), 'utf8')

    const cm = new ConfigurationManager()
    await cm.settled()

    expect(cm.getDmxRigs().map((rig) => rig.config.strobeLights.length)).toEqual([1])
    expect(cm.drainConfigCorruptRecovery()).toEqual([])
    expect(fs.readFileSync(layoutPath(dir), 'utf8')).toBe(layoutText)
    expect(fs.readdirSync(dir).filter((f) => f.startsWith('lightsLayout.'))).toEqual([
      'lightsLayout.json',
    ])
  })

  it('builds no rig from a layout that does not parse, leaving it as it is unreported', async () => {
    const dir = freshConfigDir()
    const corrupt = '{ "version": 1, "data": { not json'
    fs.writeFileSync(layoutPath(dir), corrupt)

    const cm = new ConfigurationManager()
    await cm.settled()

    expect(cm.getDmxRigs()).toEqual([])
    expect(cm.drainConfigCorruptRecovery()).toEqual([])
    expect(fs.readdirSync(dir).filter((f) => f.startsWith('lightsLayout.'))).toEqual([
      'lightsLayout.json',
    ])
    expect(fs.readFileSync(layoutPath(dir), 'utf8')).toBe(corrupt)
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

  it('writes no lightsLayout.json on a fresh install', async () => {
    const dir = freshConfigDir()

    await new ConfigurationManager().settled()

    expect(fs.existsSync(layoutPath(dir))).toBe(false)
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

describe('a light id two rigs hold', () => {
  type StoredRig = {
    id: string
    name: string
    active: boolean
    config: Record<'frontLights' | 'backLights' | 'strobeLights', Array<{ id: string }>>
  }
  const idsOf = (rig: StoredRig): string[] =>
    [...rig.config.frontLights, ...rig.config.backLights, ...rig.config.strobeLights].map(
      (light) => light.id,
    )

  const copyV070 = (dir: string, files: string[]): void => {
    for (const file of files) fs.copyFileSync(path.join(V070, file), path.join(dir, file))
  }

  /** The alpha.7 Stage rig, and a copy of it that keeps its light ids. */
  function stageAndCopy(): [StoredRig, StoredRig] {
    const [stage]: StoredRig[] = JSON.parse(
      fs.readFileSync(path.join(V070, 'dmxRigs.json'), 'utf8'),
    ).data.rigs
    const copy: StoredRig = structuredClone({
      ...stage,
      id: 'rig-copy',
      name: 'Copy',
      active: false,
    })
    copy.config.strobeLights = [structuredClone(copy.config.frontLights[0])]
    return [stage, copy]
  }

  it('gives the later rig its own ids, the same in each of its lists, and reports it', async () => {
    const dir = freshConfigDir()
    copyV070(dir, ['lights.json', 'prefs.json'])
    const [stage, copy] = stageAndCopy()
    const stored = JSON.parse(fs.readFileSync(path.join(V070, 'dmxRigs.json'), 'utf8'))
    stored.data.rigs = [stage, copy]
    fs.writeFileSync(rigsPath(dir), JSON.stringify(stored))

    const cm = new ConfigurationManager()
    await cm.settled()

    const onDisk: StoredRig[] = JSON.parse(fs.readFileSync(rigsPath(dir), 'utf8')).data.rigs
    expect(idsOf(onDisk[0])).toEqual(idsOf(stage))
    const copyIds = idsOf(onDisk[1])
    expect(copyIds.filter((id) => idsOf(stage).includes(id))).toEqual([])
    expect(onDisk[1].config.strobeLights[0].id).toBe(onDisk[1].config.frontLights[0].id)
    expect(cm.getDmxRigs().map(idsOf)).toEqual(onDisk.map(idsOf))
    const [report] = cm.drainConfigCorruptRecovery().filter((r) => r.fileName === 'dmxRigs.json')
    expect(report).toMatchObject({ reason: 'repaired' })
    expect(report.message).toContain(`'${stage.config.frontLights[0].id}'`)
    expect(report.message).toContain("rig 'Stage'")
  })

  it('refuses a rig save holding a light id another rig holds and keeps the file', async () => {
    const dir = freshConfigDir()
    copyV070(dir, ['dmxRigs.json', 'lights.json', 'prefs.json'])
    const cm = new ConfigurationManager()
    await cm.settled()
    const text = fs.readFileSync(rigsPath(dir), 'utf8')
    const [stage] = cm.getDmxRigs()
    const copy = { ...structuredClone(stage), id: 'rig-copy', name: 'Copy', active: false }

    await expect(cm.saveDmxRig(copy)).rejects.toThrow(`'${stage.config.frontLights[0].id}'`)

    expect(cm.getDmxRigs().map((rig) => rig.name)).toEqual(['Stage'])
    expect(fs.readFileSync(rigsPath(dir), 'utf8')).toBe(text)
  })
})

describe('rig writes issued back to back', () => {
  const rig = (active: boolean): DmxRig => ({
    id: 'r1',
    name: 'Rig',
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

  async function managerHolding(stored: DmxRig): Promise<ConfigurationManager> {
    freshConfigDir()
    const cm = new ConfigurationManager()
    await cm.saveDmxRig(stored)
    return cm
  }

  it('answers a delete queued behind an activation as touching an active rig', async () => {
    const cm = await managerHolding(rig(false))

    const activation = cm.saveDmxRig(rig(true), { deactivateOthers: true })
    const deletion = cm.deleteDmxRig('r1')

    expect(await activation).toBe(true)
    expect(await deletion).toBe(true)
    expect(cm.getDmxRigs()).toEqual([])
  })

  it('answers a deactivation queued behind an activation as touching an active rig', async () => {
    const cm = await managerHolding(rig(false))

    const activation = cm.saveDmxRig(rig(true), { deactivateOthers: true })
    const deactivation = cm.saveDmxRig(rig(false), { deactivateOthers: true })

    expect(await activation).toBe(true)
    expect(await deactivation).toBe(true)
    expect(cm.getActiveRigs()).toEqual([])
  })

  it('answers a deactivation queued behind another as touching no active rig', async () => {
    const cm = await managerHolding(rig(true))

    const first = cm.saveDmxRig(rig(false))
    const second = cm.saveDmxRig(rig(false))

    expect(await first).toBe(true)
    expect(await second).toBe(false)
  })

  it('answers a delete queued behind another delete as touching no active rig', async () => {
    const cm = await managerHolding(rig(true))

    const first = cm.deleteDmxRig('r1')
    const second = cm.deleteDmxRig('r1')

    expect(await first).toBe(true)
    expect(await second).toBe(false)
  })

  it('answers a save of a rig that stays inactive as touching no active rig', async () => {
    const cm = await managerHolding(rig(false))

    expect(await cm.saveDmxRig({ ...rig(false), name: 'Renamed' })).toBe(false)
    expect(await cm.deleteDmxRig('r1')).toBe(false)
  })
})

describe('a light id one rig holds twice', () => {
  type StoredLight = { id: string }
  type StoredRig = {
    name: string
    config: Record<'frontLights' | 'backLights' | 'strobeLights', StoredLight[]>
  }

  function storedRigsWith(change: (rig: StoredRig) => void): unknown {
    const stored = JSON.parse(fs.readFileSync(path.join(V070, 'dmxRigs.json'), 'utf8'))
    change(stored.data.rigs[0])
    return stored
  }

  it.each([
    ['its front list', (rig: StoredRig) => rig.config.frontLights.push(rig.config.frontLights[0])],
    [
      'its front and back lists',
      (rig: StoredRig) => rig.config.backLights.push(rig.config.frontLights[0]),
    ],
    [
      'its strobe list',
      (rig: StoredRig) => {
        rig.config.strobeLights = [rig.config.frontLights[0], rig.config.frontLights[0]]
      },
    ],
  ])('gives the later light in %s its own id and reports it', async (_, change) => {
    const dir = freshConfigDir()
    for (const file of ['lights.json', 'prefs.json']) {
      fs.copyFileSync(path.join(V070, file), path.join(dir, file))
    }
    fs.writeFileSync(rigsPath(dir), JSON.stringify(storedRigsWith(change)))

    const cm = new ConfigurationManager()
    await cm.settled()

    const [rig] = cm.getDmxRigs()
    const placed = [...rig.config.frontLights, ...rig.config.backLights].map((light) => light.id)
    expect(new Set(placed).size).toBe(placed.length)
    const strobes = rig.config.strobeLights.map((light) => light.id)
    expect(new Set(strobes).size).toBe(strobes.length)
    expect(strobes.filter((id) => placed.includes(id)).length).toBeLessThanOrEqual(1)
    const [report] = cm.drainConfigCorruptRecovery().filter((r) => r.fileName === 'dmxRigs.json')
    expect(report).toMatchObject({ reason: 'repaired' })
    expect(report.message).toContain("more than once in rig 'Stage'")
  })

  it('keeps a strobe copy of a front light on the front light id', async () => {
    const dir = freshConfigDir()
    for (const file of ['lights.json', 'prefs.json']) {
      fs.copyFileSync(path.join(V070, file), path.join(dir, file))
    }
    const stored = storedRigsWith((rig) => {
      rig.config.strobeLights = [rig.config.frontLights[0]]
    })
    fs.writeFileSync(rigsPath(dir), JSON.stringify(stored))

    const cm = new ConfigurationManager()
    await cm.settled()

    const [rig] = cm.getDmxRigs()
    expect(rig.config.strobeLights[0].id).toBe(rig.config.frontLights[0].id)
    expect(cm.drainConfigCorruptRecovery().filter((r) => r.fileName === 'dmxRigs.json')).toEqual([])
  })

  it('refuses a rig save holding one light id twice in its front list', async () => {
    const dir = freshConfigDir()
    for (const file of ['dmxRigs.json', 'lights.json', 'prefs.json']) {
      fs.copyFileSync(path.join(V070, file), path.join(dir, file))
    }
    const cm = new ConfigurationManager()
    await cm.settled()
    const text = fs.readFileSync(rigsPath(dir), 'utf8')
    const [stage] = cm.getDmxRigs()
    const twice = structuredClone(stage)
    twice.config.frontLights.push({ ...twice.config.frontLights[0] })

    await expect(cm.saveDmxRig(twice)).rejects.toThrow(`'${stage.config.frontLights[0].id}'`)

    expect(fs.readFileSync(rigsPath(dir), 'utf8')).toBe(text)
  })
})
