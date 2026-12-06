import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

const mockGetPath = jest.fn()
jest.mock('electron', () => ({
  app: { getPath: (n: string) => mockGetPath(n) },
}))

import { ConfigFile } from '../../services/configuration/ConfigFile'
import { createFileLogSink } from '../logging/fileLogSink'
import {
  resetLogConfiguration,
  setLogSink,
  setMinLogLevel,
  type LogEntry,
} from '../../shared/logger'

let home: string
let logsDir: string

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'photonics-home-'))
  logsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'photonics-logs-'))
  const appData = path.join(home, 'Library', 'Application Support')
  mockGetPath.mockImplementation((name: string) => (name === 'appData' ? appData : os.tmpdir()))
  globalThis.__PHOTONICS_CONFIG_LOGGED__ = undefined
})

afterEach(() => {
  resetLogConfiguration()
  fs.rmSync(home, { recursive: true, force: true })
  fs.rmSync(logsDir, { recursive: true, force: true })
})

it('writes the configuration lines of a first launch with the home folder as ~', async () => {
  const entries: LogEntry[] = []
  setMinLogLevel('debug')
  setLogSink((entry) => entries.push(entry))

  const prefs = new ConfigFile('prefs.json', { level: 1 }, 1)
  await prefs.settled()
  fs.writeFileSync(path.join(path.dirname(prefs.getFilePath()), 'lights.json'), '{ not json')
  const lights = new ConfigFile('lights.json', { lights: [] }, 1)
  await lights.settled()
  resetLogConfiguration()

  const { sink, close } = createFileLogSink({ logsDir, homeDir: home })
  for (const entry of entries) sink(entry)
  await close()
  const [logFile] = fs.readdirSync(logsDir)
  const text = fs.readFileSync(path.join(logsDir, logFile), 'utf-8')

  expect(entries.map((e) => e.message).join('\n')).toContain(home)
  expect(text).not.toContain(home)
  const configDir = path.join('~', 'Library', 'Application Support', 'Photonics.rocks')
  expect(text).toContain(`JSON storage directory: ${configDir}`)
  expect(text).toContain(`JSON parse failed for ${path.join(configDir, 'lights.json')}`)
})
