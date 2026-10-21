import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

const mockGetPath = jest.fn()
jest.mock('electron', () => ({
  app: { getPath: (n: string) => mockGetPath(n) },
}))

import { ConfigurationManager } from '../ConfigurationManager'

const ALPHA7_USER = path.join(
  __dirname,
  '../../../photonics-dmx/tests/historical/v0.7.0-alpha.7-user',
)
const SETTINGS_FILES = ['prefs.json', 'dmxRigs.json', 'lights.json'] as const

const createdDirs: string[] = []

afterEach(() => {
  for (const dir of createdDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

/** Seeds the alpha.7 user settings, with a byte order mark on `marked` when one is named. */
function seed(marked: string | null): string {
  const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'photonics-bom-'))
  createdDirs.push(appData)
  mockGetPath.mockImplementation((name: string) => (name === 'appData' ? appData : os.tmpdir()))
  const dir = path.join(appData, 'Photonics.rocks')
  fs.mkdirSync(dir, { recursive: true })
  for (const name of SETTINGS_FILES) {
    const text = fs.readFileSync(path.join(ALPHA7_USER, name), 'utf-8')
    fs.writeFileSync(path.join(dir, name), name === marked ? `\uFEFF${text}` : text)
  }
  return dir
}

async function launch(marked: string | null) {
  const dir = seed(marked)
  const manager = new ConfigurationManager()
  const reports = manager.drainConfigCorruptRecovery()
  await manager.settled()
  return {
    dir,
    reports,
    values: {
      rigs: manager.getDmxRigs(),
      templates: manager.getUserLights(),
      sacnConfig: manager.getPreference('sacnConfig'),
      cueDomains: manager.getPreference('cueDomains'),
    },
  }
}

describe('a settings file saved with a byte order mark', () => {
  it.each(SETTINGS_FILES)('loads every value from %s with no parse report', async (name) => {
    const clean = await launch(null)
    const marked = await launch(name)

    expect(marked.reports.filter((r) => r.reason === 'parse')).toEqual([])
    expect(marked.values).toEqual(clean.values)
    expect(fs.readdirSync(marked.dir).filter((f) => f.includes('.corrupt-'))).toEqual([])
  })
})
