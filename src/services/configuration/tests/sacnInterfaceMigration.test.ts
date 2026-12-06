import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

const mockGetPath = jest.fn()
jest.mock('electron', () => ({
  app: { getPath: (n: string) => mockGetPath(n) },
}))

jest.mock('dgram', () => {
  const { FakeUdpSocket } = jest.requireActual<
    typeof import('../../../photonics-dmx/tests/helpers/fakeUdpSocket')
  >('../../../photonics-dmx/tests/helpers/fakeUdpSocket')
  return { Socket: FakeUdpSocket, createSocket: (options: unknown) => new FakeUdpSocket(options) }
})

import { PreferencesConfigFile } from '../PreferencesConfigFile'
import { DEFAULT_PREFERENCES, type AppPreferences } from '../configurationDefaults'
import { healStoredSenderConfigs } from '../preferencesLoadRepair'
import {
  validateSenderEnablePayload,
  validateStoredSacnConfig,
} from '../../../main/ipc/validation/senderValidation'
import { SacnSender } from '../../../photonics-dmx/senders/SacnSender'
import { fakeNetworkInterfaces } from '../../../photonics-dmx/tests/helpers/fakeNetworkInterfaces'
import { fakeSockets } from '../../../photonics-dmx/tests/helpers/fakeUdpSocket'

const ALPHA7_USER_PREFS = path.join(
  __dirname,
  '../../../photonics-dmx/tests/historical/v0.7.0-alpha.7-user/prefs.json',
)

/** This machine's interfaces with a dock adapter, en9, plugged in. */
const withDockAdapter = (): ReturnType<typeof fakeNetworkInterfaces> => ({
  ...fakeNetworkInterfaces(),
  en9: [
    {
      address: '10.0.9.20',
      netmask: '255.255.255.0',
      family: 'IPv4',
      mac: '00:00:00:00:00:09',
      internal: false,
      cidr: '10.0.9.20/24',
    },
  ],
})

const withInterface = (networkInterface: string): AppPreferences => ({
  ...DEFAULT_PREFERENCES,
  sacnConfig: { universe: 3, useUnicast: false, networkInterface },
})

describe('stored sACN network interface', () => {
  beforeEach(() => {
    jest
      .spyOn(jest.requireActual<typeof os>('os'), 'networkInterfaces')
      .mockImplementation(fakeNetworkInterfaces)
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it.each([
    ['an interface name', 'en0'],
    ['another address of the interface', 'fe80::1'],
  ])('moves %s onto its IPv4 address', (_label, stored) => {
    const out = healStoredSenderConfigs(withInterface(stored))

    expect(out.sacnConfig).toEqual({ universe: 3, useUnicast: false, networkInterface: '10.0.0.5' })
    expect(validateStoredSacnConfig(out.sacnConfig).ok).toBe(true)
  })

  it('moves a loopback interface name onto its internal address', () => {
    expect(healStoredSenderConfigs(withInterface('lo0')).sacnConfig?.networkInterface).toBe(
      '127.0.0.1',
    )
  })

  it.each(['10.0.0.5', '10.0.0.99', ''])('keeps a stored %p as it is', (stored) => {
    const prefs = withInterface(stored)
    expect(healStoredSenderConfigs(prefs)).toBe(prefs)
  })

  it.each(['en9', 'constructor'])(
    'keeps an interface name %p this machine does not have',
    (stored) => {
      const prefs = withInterface(stored)

      expect(healStoredSenderConfigs(prefs)).toBe(prefs)
      expect(validateStoredSacnConfig(prefs.sacnConfig).ok).toBe(true)
    },
  )

  describe('on load', () => {
    const dirs: string[] = []

    afterAll(() => {
      for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true })
    })

    function load(stored: AppPreferences, onCorruptRecovery: jest.Mock): AppPreferences {
      const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'photonics-prefs-'))
      dirs.push(appData)
      mockGetPath.mockImplementation((name: string) => (name === 'appData' ? appData : ''))
      const configDir = path.join(appData, 'Photonics.rocks')
      fs.mkdirSync(configDir, { recursive: true })
      fs.writeFileSync(
        path.join(configDir, 'prefs.json'),
        JSON.stringify({ version: 7, data: stored }),
      )
      return new PreferencesConfigFile({ onCorruptRecovery }).get()
    }

    it('loads a stored interface name as its address, silently, and keeps the rest of the file', () => {
      const onCorruptRecovery = jest.fn()
      const prefs = load({ ...withInterface('en0'), yargFallbackCueTimeMs: 77 }, onCorruptRecovery)

      expect(prefs.sacnConfig?.networkInterface).toBe('10.0.0.5')
      expect(prefs.yargFallbackCueTimeMs).toBe(77)
      expect(onCorruptRecovery).not.toHaveBeenCalled()
    })
  })

  describe('named by an Alpha 7 prefs file', () => {
    const dirs: string[] = []
    let sender: SacnSender | undefined

    afterEach(async () => {
      await sender?.stop()
      sender = undefined
      fakeSockets.length = 0
    })

    afterAll(() => {
      for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true })
    })

    /** Loads the Alpha 7 user's prefs.json holding `en9`, and answers the file left on disk. */
    function loadAlpha7(onCorruptRecovery: jest.Mock): { prefs: AppPreferences; onDisk: unknown } {
      const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'photonics-prefs-'))
      dirs.push(appData)
      mockGetPath.mockImplementation((name: string) => (name === 'appData' ? appData : ''))
      const stored = JSON.parse(fs.readFileSync(ALPHA7_USER_PREFS, 'utf-8'))
      stored.data.sacnConfig = { ...stored.data.sacnConfig, networkInterface: 'en9' }
      const prefsPath = path.join(appData, 'Photonics.rocks', 'prefs.json')
      fs.mkdirSync(path.dirname(prefsPath), { recursive: true })
      fs.writeFileSync(prefsPath, JSON.stringify(stored))
      const prefs = new PreferencesConfigFile({ onCorruptRecovery }).get()
      return { prefs, onDisk: JSON.parse(fs.readFileSync(prefsPath, 'utf-8')) }
    }

    /** Starts sACN as the output switch does, from the stored settings. */
    async function startFrom(prefs: AppPreferences): Promise<void> {
      const enable = validateSenderEnablePayload({ sender: 'sacn', ...prefs.sacnConfig })
      if (!enable.ok || enable.value.sender !== 'sacn') {
        throw new Error(`the stored sACN settings were refused: ${JSON.stringify(enable)}`)
      }
      sender = new SacnSender(enable.value)
      await sender.start()
    }

    it('keeps the name in memory and on disk while the adapter is unplugged', () => {
      const onCorruptRecovery = jest.fn()
      const { prefs, onDisk } = loadAlpha7(onCorruptRecovery)

      expect(prefs.sacnConfig?.networkInterface).toBe('en9')
      expect(onDisk).toEqual(
        expect.objectContaining({
          data: expect.objectContaining({
            sacnConfig: expect.objectContaining({ networkInterface: 'en9' }),
          }),
        }),
      )
      expect(onCorruptRecovery).not.toHaveBeenCalled()
    })

    it('refuses to start sACN on the unplugged adapter with the missing interface error', async () => {
      const { prefs } = loadAlpha7(jest.fn())

      await expect(startFrom(prefs)).rejects.toThrow("Network interface 'en9' not found")
    })

    it('loads the name as its address and starts sACN on it once the adapter is plugged in', async () => {
      jest
        .spyOn(jest.requireActual<typeof os>('os'), 'networkInterfaces')
        .mockImplementation(withDockAdapter)
      const { prefs } = loadAlpha7(jest.fn())

      expect(prefs.sacnConfig?.networkInterface).toBe('10.0.9.20')
      await startFrom(prefs)
      expect(fakeSockets.at(-1)?.setMulticastInterface).toHaveBeenLastCalledWith('10.0.9.20')
    })
  })
})
