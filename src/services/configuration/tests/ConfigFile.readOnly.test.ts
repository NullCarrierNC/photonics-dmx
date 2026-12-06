import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

const mockGetPath = jest.fn()
jest.mock('electron', () => ({
  app: { getPath: (n: string) => mockGetPath(n) },
}))

import { ConfigFile } from '../ConfigFile'

type Stored = { a: number }

let appData: string
let configDir: string
let fileCounter = 0
const readOnlyFiles: string[] = []

beforeAll(() => {
  appData = fs.mkdtempSync(path.join(os.tmpdir(), 'photonics-cfg-read-only-'))
  configDir = path.join(appData, 'Photonics.rocks')
  fs.mkdirSync(configDir, { recursive: true })
  mockGetPath.mockImplementation((name: string) => (name === 'appData' ? appData : os.tmpdir()))
})

afterAll(() => {
  for (const file of readOnlyFiles) fs.chmodSync(file, 0o644)
  fs.rmSync(appData, { recursive: true, force: true })
})

/** Writes `text` as a read-only settings file. */
function readOnly(text: string): { filename: string; filePath: string } {
  const filename = `read-only-${fileCounter++}.json`
  const filePath = path.join(configDir, filename)
  fs.writeFileSync(filePath, text)
  fs.chmodSync(filePath, 0o444)
  readOnlyFiles.push(filePath)
  return { filename, filePath }
}

const modeOf = (filePath: string): number => fs.statSync(filePath).mode & 0o777

describe('ConfigFile read-only file', () => {
  it('loads a read-only file a migration would rewrite and leaves it as it is', async () => {
    const original = JSON.stringify({ version: 1, data: { a: 7 } })
    const { filename, filePath } = readOnly(original)

    const file = new ConfigFile<Stored>(filename, { a: 0 }, 2)
    await file.settled()

    expect(file.get()).toEqual({ a: 7 })
    expect(fs.readFileSync(filePath, 'utf-8')).toBe(original)
    expect(modeOf(filePath)).toBe(0o444)
    const base = path.basename(filename, '.json')
    expect(fs.readdirSync(configDir).filter((name) => name.startsWith(`${base}.v`))).toEqual([])
  })

  it('refuses a save over a read-only file, keeping the file and the data it holds', async () => {
    const original = JSON.stringify({ version: 1, data: { a: 7 } })
    const { filename, filePath } = readOnly(original)
    const file = new ConfigFile<Stored>(filename, { a: 0 }, 1)

    await expect(file.mutate(() => ({ a: 9 }))).rejects.toThrow(`${filename} is read-only`)

    expect(file.get()).toEqual({ a: 7 })
    expect(fs.readFileSync(filePath, 'utf-8')).toBe(original)
    expect(modeOf(filePath)).toBe(0o444)
  })
})

describe('ConfigFile opened read-only', () => {
  /** Writes `text` as a writable settings file, or none when it is undefined. */
  function stored(text: string | undefined): { filename: string; filePath: string } {
    const filename = `opened-read-only-${fileCounter++}.json`
    const filePath = path.join(configDir, filename)
    if (text !== undefined) fs.writeFileSync(filePath, text)
    return { filename, filePath }
  }

  /** The copies kept beside `filename`, such as a corrupt or older copy. */
  const keptBeside = (filename: string): string[] =>
    fs
      .readdirSync(configDir)
      .filter(
        (name) => name !== filename && name.startsWith(`${path.basename(filename, '.json')}.`),
      )

  it('keeps a migration and a repair in memory and leaves the file as it is', async () => {
    const original = JSON.stringify({ version: 1, data: { a: 7 } })
    const { filename, filePath } = stored(original)

    const file = new ConfigFile<Stored>(filename, { a: 0 }, 2, {
      normalizeLoaded: (data) => ({ a: data.a + 1 }),
      readOnly: true,
    })
    await file.settled()

    expect(file.get()).toEqual({ a: 8 })
    expect(fs.readFileSync(filePath, 'utf-8')).toBe(original)
    expect(keptBeside(filename)).toEqual([])
  })

  it('leaves a file that does not parse where it is, with defaults in use', async () => {
    const { filename, filePath } = stored('{ "version": 1, "data": { not json')
    const onCorruptRecovery = jest.fn()

    const file = new ConfigFile<Stored>(filename, { a: 0 }, 1, {
      onCorruptRecovery,
      readOnly: true,
    })
    await file.settled()

    expect(file.get()).toEqual({ a: 0 })
    expect(fs.readFileSync(filePath, 'utf-8')).toBe('{ "version": 1, "data": { not json')
    expect(keptBeside(filename)).toEqual([])
    expect(onCorruptRecovery).not.toHaveBeenCalled()
  })

  it('writes no file when there is none', async () => {
    const { filename, filePath } = stored(undefined)

    const file = new ConfigFile<Stored>(filename, { a: 0 }, 1, { readOnly: true })
    await file.settled()

    expect(file.get()).toEqual({ a: 0 })
    expect(fs.existsSync(filePath)).toBe(false)
  })

  it('refuses a save, keeping the file and the data it holds', async () => {
    const original = JSON.stringify({ version: 1, data: { a: 7 } })
    const { filename, filePath } = stored(original)
    const file = new ConfigFile<Stored>(filename, { a: 0 }, 1, { readOnly: true })

    await expect(file.mutate(() => ({ a: 9 }))).rejects.toThrow(`${filename} is only read`)

    expect(file.get()).toEqual({ a: 7 })
    expect(fs.readFileSync(filePath, 'utf-8')).toBe(original)
  })
})
