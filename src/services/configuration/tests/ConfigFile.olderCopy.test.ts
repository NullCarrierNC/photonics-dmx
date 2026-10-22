import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

const mockGetPath = jest.fn()
jest.mock('electron', () => ({
  app: { getPath: (n: string) => mockGetPath(n) },
}))

jest.mock('fs/promises', () => {
  const actual = jest.requireActual<typeof import('fs/promises')>('fs/promises')
  return { ...actual, copyFile: jest.fn(actual.copyFile) }
})

import * as fsPromises from 'fs/promises'
import { ConfigFile } from '../ConfigFile'

const copyFileMock = jest.mocked(fsPromises.copyFile)

type Stored = { a: number; added?: boolean; schema?: number }

const CURRENT_VERSION = 2

const schemaOf = (data: unknown): number | undefined =>
  typeof data === 'object' && data !== null && 'schema' in data && typeof data.schema === 'number'
    ? data.schema
    : undefined

let appData: string
let configDir: string
let fileCounter = 0

beforeAll(() => {
  appData = fs.mkdtempSync(path.join(os.tmpdir(), 'photonics-cfg-older-copy-'))
  configDir = path.join(appData, 'Photonics.rocks')
  fs.mkdirSync(configDir, { recursive: true })
  mockGetPath.mockImplementation((name: string) => (name === 'appData' ? appData : os.tmpdir()))
})

afterAll(() => {
  fs.rmSync(appData, { recursive: true, force: true })
})

/** Writes `text` as a new settings file and returns its name without the extension. */
function stored(text: string): { filename: string; base: string; filePath: string } {
  const base = `older-${fileCounter++}`
  const filename = `${base}.json`
  const filePath = path.join(configDir, filename)
  fs.writeFileSync(filePath, text)
  return { filename, base, filePath }
}

const open = (filename: string, normalize?: (data: Stored) => Stored): ConfigFile<Stored> =>
  new ConfigFile<Stored>(filename, { a: 0 }, CURRENT_VERSION, {
    ...(normalize ? { normalizeLoaded: normalize } : {}),
  })

/** The copies kept beside `base`, named without the time they were kept, with their bytes. */
const olderCopies = (base: string): { name: string; text: string }[] =>
  fs
    .readdirSync(configDir)
    .filter((name) => name.startsWith(`${base}.v`))
    .map((name) => ({
      name: name.replace(/-\d{4}-\d\d-\d\dT[\d-.]+Z\.json$/, '.json'),
      text: fs.readFileSync(path.join(configDir, name), 'utf-8'),
    }))

describe('ConfigFile older copy', () => {
  it('keeps the file as it was stored before a migration writes it in the new format', async () => {
    const original = JSON.stringify({ version: 1, data: { a: 7 } })
    const { filename, base, filePath } = stored(original)

    const file = open(filename)
    await file.settled()

    expect(JSON.parse(fs.readFileSync(filePath, 'utf-8')).version).toBe(CURRENT_VERSION)
    expect(olderCopies(base)).toEqual([{ name: `${base}.v1.json`, text: original }])
  })

  it('keeps the file as it was stored before a load repair writes it', async () => {
    const original = JSON.stringify({ version: CURRENT_VERSION, data: { a: 7 } })
    const { filename, base } = stored(original)

    const file = open(filename, (data) => (data.added ? data : { ...data, added: true }))
    await file.settled()

    expect(file.get()).toEqual({ a: 7, added: true })
    expect(olderCopies(base)).toEqual([
      { name: `${base}.v${CURRENT_VERSION}.json`, text: original },
    ])
  })

  it('keeps one copy of the stored file when a load migration follows a load write', async () => {
    const original = JSON.stringify({ version: 1, data: { a: 7 } })
    const { filename, base } = stored(original)

    const file = open(filename)
    file.applyLoadMigration({ a: 8 })
    await file.settled()

    expect(olderCopies(base)).toEqual([{ name: `${base}.v1.json`, text: original }])
  })

  it('keeps the stored file before a load migration on a file the load left as it was', async () => {
    const original = JSON.stringify({ version: CURRENT_VERSION, data: { a: 7 } })
    const { filename, base } = stored(original)

    const file = open(filename)
    file.applyLoadMigration({ a: 8 })
    await file.settled()

    expect(olderCopies(base)).toEqual([
      { name: `${base}.v${CURRENT_VERSION}.json`, text: original },
    ])
  })

  it('keeps no copy of a current file a load leaves as it is, or of a save', async () => {
    const { filename, base } = stored(JSON.stringify({ version: CURRENT_VERSION, data: { a: 7 } }))

    const file = open(filename)
    await file.mutate(() => ({ a: 9 }))
    await file.settled()
    open(filename)

    expect(olderCopies(base)).toEqual([])
  })

  it('keeps the copy at the first save after a load write whose copy failed', async () => {
    const original = JSON.stringify({ version: 1, data: { a: 7 } })
    const { filename, base, filePath } = stored(original)
    copyFileMock.mockImplementationOnce(() =>
      Promise.reject(Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' })),
    )

    const file = open(filename)
    await file.settled()
    expect(fs.readFileSync(filePath, 'utf-8')).toBe(original)
    await file.mutate(() => ({ a: 9 }))

    expect(olderCopies(base)).toEqual([{ name: `${base}.v1.json`, text: original }])
    expect(JSON.parse(fs.readFileSync(filePath, 'utf-8')).data).toEqual({ a: 9 })
  })

  it('names the copy by the version the data carries inside the file', async () => {
    const original = JSON.stringify({ version: CURRENT_VERSION, data: { a: 7, schema: 4 } })
    const { filename, base } = stored(original)

    const file = new ConfigFile<Stored>(filename, { a: 0 }, CURRENT_VERSION, {
      normalizeLoaded: (data) => (data.schema === 5 ? data : { ...data, schema: 5 }),
      dataVersions: [{ of: schemaOf, readsUpTo: 5 }],
    })
    await file.settled()

    expect(olderCopies(base)).toEqual([{ name: `${base}.v4.json`, text: original }])
  })

  it('writes no copy for a file a load creates from the defaults', async () => {
    const base = `older-${fileCounter++}`

    const file = open(`${base}.json`)
    await file.settled()

    expect(fs.existsSync(path.join(configDir, `${base}.json`))).toBe(true)
    expect(olderCopies(base)).toEqual([])
  })
})
