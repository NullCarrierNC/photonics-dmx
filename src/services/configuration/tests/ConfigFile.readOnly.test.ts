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

    await expect(file.update({ a: 9 })).rejects.toThrow(`${filename} is read-only`)

    expect(file.get()).toEqual({ a: 7 })
    expect(fs.readFileSync(filePath, 'utf-8')).toBe(original)
    expect(modeOf(filePath)).toBe(0o444)
  })
})
