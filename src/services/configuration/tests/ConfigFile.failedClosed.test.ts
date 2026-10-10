import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

const mockGetPath = jest.fn()
jest.mock('electron', () => ({
  app: { getPath: (n: string) => mockGetPath(n) },
}))

import { ConfigFile } from '../ConfigFile'
import type { ConfigCorruptInfo, ConfigRepairReport } from '../configCorruptTypes'

type Stored = { level: number; name: string }

let appData: string
let configDir: string
let fileCounter = 0

beforeAll(() => {
  appData = fs.mkdtempSync(path.join(os.tmpdir(), 'photonics-cfg-failed-closed-'))
  configDir = path.join(appData, 'Photonics.rocks')
  fs.mkdirSync(configDir, { recursive: true })
  mockGetPath.mockImplementation((name: string) => (name === 'appData' ? appData : os.tmpdir()))
})

afterAll(() => {
  fs.rmSync(appData, { recursive: true, force: true })
})

function stored(version: number, data: unknown): { filename: string; filePath: string } {
  const filename = `failed-closed-${fileCounter++}.json`
  const filePath = path.join(configDir, filename)
  fs.writeFileSync(filePath, JSON.stringify({ version, data }))
  return { filename, filePath }
}

/** Holds an unreadable level at 0, the safe end, where the default is 1. */
function holdLevelSafe(data: Stored, report: ConfigRepairReport): Stored {
  if (typeof data.level === 'number') return data
  report('level set to 0', 'failedClosed')
  return { ...data, level: 0 }
}

function open(filename: string, recoveries: ConfigCorruptInfo[]): ConfigFile<Stored> {
  return new ConfigFile<Stored>(filename, { level: 1, name: '' }, 1, {
    onCorruptRecovery: (info) => recoveries.push(info),
    normalizeLoaded: holdLevelSafe,
  })
}

describe('a load repair that holds a value safe', () => {
  it('keeps the held value and the rest of the file and reports it', async () => {
    const { filename, filePath } = stored(1, { level: 'loud', name: 'kept' })
    const recoveries: ConfigCorruptInfo[] = []

    const file = open(filename, recoveries)
    await file.settled()

    expect(file.get()).toEqual({ level: 0, name: 'kept' })
    expect(JSON.parse(fs.readFileSync(filePath, 'utf8')).data).toEqual({ level: 0, name: 'kept' })
    expect(recoveries).toEqual([
      expect.objectContaining({
        fileName: filename,
        reason: 'failedClosed',
        message: 'level set to 0',
      }),
    ])
  })

  it('marks the hold in a newer build file as kept on disk', () => {
    const { filename } = stored(2, { level: null, name: 'kept' })
    const recoveries: ConfigCorruptInfo[] = []

    open(filename, recoveries)

    expect(recoveries).toEqual([
      expect.objectContaining({ reason: 'failedClosed', keptOnDisk: true }),
      expect.objectContaining({ reason: 'newerVersion' }),
    ])
  })
})
