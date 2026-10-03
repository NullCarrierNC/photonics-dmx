import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

const mockGetPath = jest.fn()
jest.mock('electron', () => ({
  app: { getPath: (n: string) => mockGetPath(n) },
}))

jest.mock('fs', () => {
  const actual = jest.requireActual('fs')
  return {
    ...actual,
    readFileSync: jest.fn(actual.readFileSync),
    renameSync: jest.fn(actual.renameSync),
  }
})

import { ConfigFile } from '../ConfigFile'
import type { ConfigCorruptInfo } from '../configCorruptTypes'

type Stored = { token: string }

const actualFs = jest.requireActual<typeof fs>('fs')
const readFileSyncMock = jest.mocked(fs.readFileSync)
const renameSyncMock = jest.mocked(fs.renameSync)

// Links need a privilege Windows does not give by default.
const itWithLinks = process.platform === 'win32' ? it.skip : it

let appData: string
let configDir: string
let elsewhere: string
let fileCounter = 0

beforeAll(() => {
  appData = fs.mkdtempSync(path.join(os.tmpdir(), 'photonics-cfg-storage-'))
  configDir = path.join(appData, 'Photonics.rocks')
  elsewhere = path.join(appData, 'synced')
  fs.mkdirSync(configDir, { recursive: true })
  fs.mkdirSync(elsewhere, { recursive: true })
  mockGetPath.mockImplementation((name: string) => (name === 'appData' ? appData : os.tmpdir()))
})

afterAll(() => {
  fs.rmSync(appData, { recursive: true, force: true })
})

afterEach(() => {
  readFileSyncMock.mockImplementation(actualFs.readFileSync)
  renameSyncMock.mockImplementation(actualFs.renameSync)
})

const nextName = (): string => `storage-${fileCounter++}.json`
const envelope = (token: string): string => JSON.stringify({ version: 1, data: { token } })
const errno = (code: string): NodeJS.ErrnoException =>
  Object.assign(new Error(`${code}: simulated`), { code })

function open(filename: string): { cf: ConfigFile<Stored>; recoveries: ConfigCorruptInfo[] } {
  const recoveries: ConfigCorruptInfo[] = []
  const cf = new ConfigFile<Stored>(filename, { token: 'default' }, 1, {
    onCorruptRecovery: (info) => recoveries.push(info),
  })
  return { cf, recoveries }
}

/** A config file kept as a link to a file in another folder. */
function linkedFile(targetText: string | null): { filename: string; target: string } {
  const filename = nextName()
  const target = path.join(elsewhere, filename)
  if (targetText !== null) fs.writeFileSync(target, targetText)
  fs.symlinkSync(target, path.join(configDir, filename))
  return { filename, target }
}

const isLink = (filename: string): boolean =>
  fs.lstatSync(path.join(configDir, filename)).isSymbolicLink()

const backupsOf = (filename: string): string[] =>
  fs
    .readdirSync(elsewhere)
    .filter((f) => f.startsWith(`${path.basename(filename, '.json')}.corrupt-`))

const tokenIn = (filePath: string): string =>
  JSON.parse(fs.readFileSync(filePath, 'utf8')).data.token

describe('ConfigFile reading a stored file', () => {
  it.each(['EBUSY', 'EPERM', 'EACCES'])('loads a file whose first read fails with %s', (code) => {
    const filename = nextName()
    fs.writeFileSync(path.join(configDir, filename), envelope('stored'))
    let refused = 0
    readFileSyncMock.mockImplementation((file, options) => {
      if (String(file).endsWith(filename) && refused++ === 0) throw errno(code)
      return actualFs.readFileSync(file, options)
    })

    const { cf, recoveries } = open(filename)

    expect(cf.get().token).toBe('stored')
    expect(recoveries).toEqual([])
    expect(fs.readdirSync(configDir).filter((f) => f.includes('.corrupt-'))).toEqual([])
  })
})

describe('ConfigFile kept as a link', () => {
  itWithLinks('saves through the link to its target', async () => {
    const { filename, target } = linkedFile(envelope('stored'))
    const { cf } = open(filename)

    await cf.update({ token: 'saved' })

    expect(isLink(filename)).toBe(true)
    expect(tokenIn(target)).toBe('saved')
  })

  itWithLinks('moves a corrupt target aside beside it and keeps the link', async () => {
    const { filename, target } = linkedFile('{ not json')
    const { cf, recoveries } = open(filename)

    await cf.update({ token: 'saved' })

    expect(recoveries).toEqual([expect.objectContaining({ fileName: filename, reason: 'parse' })])
    expect(isLink(filename)).toBe(true)
    expect(tokenIn(target)).toBe('saved')
    const backups = backupsOf(filename)
    expect(backups).toHaveLength(1)
    expect(fs.readFileSync(path.join(elsewhere, backups[0]), 'utf8')).toBe('{ not json')
  })

  itWithLinks('moves a corrupt target left in place aside at the next save', async () => {
    const { filename, target } = linkedFile('{ not json')
    renameSyncMock.mockImplementation(() => {
      throw errno('EPERM')
    })
    const { cf, recoveries } = open(filename)
    renameSyncMock.mockImplementation(actualFs.renameSync)

    await cf.update({ token: 'saved' })

    expect(recoveries).toEqual([expect.objectContaining({ leftInPlace: true })])
    expect(isLink(filename)).toBe(true)
    expect(tokenIn(target)).toBe('saved')
    expect(backupsOf(filename)).toHaveLength(1)
  })

  itWithLinks('creates the missing target of a link at the first save', async () => {
    const { filename, target } = linkedFile(null)
    const { cf } = open(filename)

    await cf.update({ token: 'saved' })

    expect(isLink(filename)).toBe(true)
    expect(tokenIn(target)).toBe('saved')
  })

  itWithLinks('follows a relative link to another link to the file', async () => {
    const filename = nextName()
    const target = path.join(elsewhere, filename)
    fs.writeFileSync(target, envelope('stored'))
    fs.symlinkSync(path.join('..', 'synced', filename), path.join(elsewhere, `hop-${filename}`))
    fs.symlinkSync(path.join(elsewhere, `hop-${filename}`), path.join(configDir, filename))
    const { cf } = open(filename)

    await cf.update({ token: 'saved' })

    expect(cf.get().token).toBe('saved')
    expect(isLink(filename)).toBe(true)
    expect(tokenIn(target)).toBe('saved')
  })

  itWithLinks('refuses to save through a loop of links', async () => {
    const filename = nextName()
    fs.symlinkSync(path.join(elsewhere, filename), path.join(configDir, filename))
    fs.symlinkSync(path.join(configDir, filename), path.join(elsewhere, filename))
    const { cf } = open(filename)

    await expect(cf.update({ token: 'saved' })).rejects.toThrow(/loop of links/)

    expect(isLink(filename)).toBe(true)
  })
})
