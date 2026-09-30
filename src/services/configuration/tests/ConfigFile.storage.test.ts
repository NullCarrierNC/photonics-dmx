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
  }
})

import { ConfigFile } from '../ConfigFile'
import type { ConfigCorruptInfo } from '../configCorruptTypes'

type Stored = { token: string }

const actualFs = jest.requireActual<typeof fs>('fs')
const readFileSyncMock = jest.mocked(fs.readFileSync)

let appData: string
let configDir: string
let fileCounter = 0

beforeAll(() => {
  appData = fs.mkdtempSync(path.join(os.tmpdir(), 'photonics-cfg-storage-'))
  configDir = path.join(appData, 'Photonics.rocks')
  fs.mkdirSync(configDir, { recursive: true })
  mockGetPath.mockImplementation((name: string) => (name === 'appData' ? appData : os.tmpdir()))
})

afterAll(() => {
  fs.rmSync(appData, { recursive: true, force: true })
})

afterEach(() => {
  readFileSyncMock.mockImplementation(actualFs.readFileSync)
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
