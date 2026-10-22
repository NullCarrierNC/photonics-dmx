import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

const mockGetPath = jest.fn()
jest.mock('electron', () => ({
  app: { getPath: (n: string) => mockGetPath(n) },
}))

import { ConfigFile } from '../ConfigFile'

type Stored = { token: string }

// Links need a privilege Windows does not give by default.
const itWithLinks = process.platform === 'win32' ? it.skip : it

let appData: string
let configDir: string
let elsewhere: string
let fileCounter = 0

beforeAll(() => {
  appData = fs.mkdtempSync(path.join(os.tmpdir(), 'photonics-cfg-automatic-'))
  configDir = path.join(appData, 'Photonics.rocks')
  elsewhere = path.join(appData, 'synced')
  fs.mkdirSync(configDir, { recursive: true })
  fs.mkdirSync(elsewhere, { recursive: true })
  mockGetPath.mockImplementation((name: string) => (name === 'appData' ? appData : os.tmpdir()))
})

afterAll(() => {
  fs.rmSync(appData, { recursive: true, force: true })
})

beforeEach(() => {
  for (const level of ['log', 'info', 'warn', 'error'] as const) {
    jest.spyOn(console, level).mockImplementation(() => {})
  }
})

afterEach(() => {
  jest.restoreAllMocks()
})

const nextName = (): string => `automatic-${fileCounter++}.json`
const envelope = (token: string, version = 1): string =>
  JSON.stringify({ version, data: { token } })
const open = (filename: string): ConfigFile<Stored> =>
  new ConfigFile<Stored>(filename, { token: 'default' }, 1)
const saved = (): Stored => ({ token: 'saved' })
const tokenIn = (filePath: string): string =>
  JSON.parse(fs.readFileSync(filePath, 'utf8')).data.token

/** A config file kept as a link to a file in another folder that is not there yet. */
function linkToMissingTarget(): { filename: string; target: string } {
  const filename = nextName()
  const target = path.join(elsewhere, filename)
  fs.symlinkSync(target, path.join(configDir, filename))
  return { filename, target }
}

describe('ConfigFile automatic changes', () => {
  itWithLinks('skips an automatic change while the file is held in place', async () => {
    const { filename, target } = linkToMissingTarget()
    const cf = open(filename)

    await cf.mutate(saved, { automatic: true })

    expect(fs.existsSync(target)).toBe(false)
    expect(cf.isHeld()).toBe(true)
    expect(cf.get().token).toBe('default')
  })

  itWithLinks("writes the user's change to a file held in place", async () => {
    const { filename, target } = linkToMissingTarget()
    const cf = open(filename)
    await cf.mutate(saved, { automatic: true })

    await cf.mutate(saved)

    expect(tokenIn(target)).toBe('saved')
    expect(cf.isHeld()).toBe(false)
  })

  itWithLinks('adopts a held file restored since the load and skips that turn', async () => {
    const { filename, target } = linkToMissingTarget()
    const cf = open(filename)
    const stored = envelope('restored')
    fs.writeFileSync(target, stored)

    await cf.mutate(saved, { automatic: true })

    expect(cf.get().token).toBe('restored')
    expect(cf.isHeld()).toBe(false)
    expect(fs.readFileSync(target, 'utf8')).toBe(stored)
  })

  itWithLinks('applies the next automatic change to the adopted file', async () => {
    const { filename, target } = linkToMissingTarget()
    const cf = open(filename)
    fs.writeFileSync(target, envelope('restored'))
    await cf.mutate(saved, { automatic: true })

    await cf.mutate((current) => ({ token: `${current.token} and saved` }), { automatic: true })

    expect(tokenIn(target)).toBe('restored and saved')
  })

  it("skips an automatic change to a newer build's file and logs nothing", async () => {
    const filename = nextName()
    const filePath = path.join(configDir, filename)
    const text = envelope('newer', 2)
    fs.writeFileSync(filePath, text)
    const cf = open(filename)
    const errors = jest.mocked(console.error)
    errors.mockClear()

    await expect(cf.mutate(saved, { automatic: true })).resolves.toBeUndefined()

    expect(fs.readFileSync(filePath, 'utf8')).toBe(text)
    expect(errors).not.toHaveBeenCalled()
  })

  it("refuses the user's change to a newer build's file", async () => {
    const filename = nextName()
    const filePath = path.join(configDir, filename)
    const text = envelope('newer', 2)
    fs.writeFileSync(filePath, text)
    const cf = open(filename)

    await expect(cf.mutate(saved)).rejects.toThrow('newer version')
    expect(fs.readFileSync(filePath, 'utf8')).toBe(text)
  })
})
