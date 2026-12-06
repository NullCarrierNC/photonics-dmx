import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import {
  failFolderFlush,
  restoreFolderFlush,
} from '../../../photonics-dmx/tests/helpers/failingFolderFlush'

const mockGetPath = jest.fn()
jest.mock('electron', () => ({
  app: { getPath: (n: string) => mockGetPath(n) },
}))

jest.mock('fs/promises', () => {
  const actual = jest.requireActual<typeof import('fs/promises')>('fs/promises')
  return { ...actual, open: jest.fn(actual.open) }
})

import { ConfigFile } from '../ConfigFile'

type Settings = { a: number; b: number }

let appData: string
let configDir: string

beforeEach(() => {
  appData = fs.mkdtempSync(path.join(os.tmpdir(), 'photonics-cfg-flush-'))
  configDir = path.join(appData, 'Photonics.rocks')
  fs.mkdirSync(configDir)
  mockGetPath.mockImplementation((name: string) => (name === 'appData' ? appData : os.tmpdir()))
  jest.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  restoreFolderFlush()
  jest.restoreAllMocks()
  fs.rmSync(appData, { recursive: true, force: true })
})

const onDisk = (filePath: string): Settings => JSON.parse(fs.readFileSync(filePath, 'utf-8')).data

describe('ConfigFile with a folder that cannot be flushed', () => {
  it('keeps a change whose folder flush failed when the next change saves', async () => {
    const filePath = path.join(configDir, 'settings.json')
    fs.writeFileSync(filePath, JSON.stringify({ version: 1, data: { a: 0, b: 0 } }))
    const cf = new ConfigFile<Settings>('settings.json', { a: 0, b: 0 })
    failFolderFlush(configDir)

    await expect(cf.mutate((current) => ({ ...current, a: 1 }))).resolves.toBeUndefined()

    expect(cf.get()).toEqual(onDisk(filePath))
    restoreFolderFlush()
    await cf.mutate((current) => ({ ...current, b: 1 }))
    expect(onDisk(filePath)).toEqual({ a: 1, b: 1 })
  })
})
