import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

const mockGetPath = jest.fn()
jest.mock('electron', () => ({
  app: { getPath: (n: string) => mockGetPath(n) },
}))

import { PreferencesConfigFile } from '../PreferencesConfigFile'
import { DEFAULT_PREFERENCES, type AppPreferences } from '../configurationDefaults'
import { healStoredSenderConfigs } from '../preferencesLoadRepair'
import { validateStoredSacnConfig } from '../../../main/ipc/validation/senderValidation'
import { fakeNetworkInterfaces } from '../../../photonics-dmx/tests/helpers/fakeNetworkInterfaces'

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

  it('puts an interface this machine does not have back to the system choice and says so', () => {
    const report = jest.fn()
    const out = healStoredSenderConfigs(withInterface('en9'), report)

    expect(out.sacnConfig?.networkInterface).toBe('')
    expect(report).toHaveBeenCalledWith('Reset to default: sacnConfig.networkInterface')
  })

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

    it('loads a stored interface name as its address, keeps the rest of the file and says so', () => {
      const onCorruptRecovery = jest.fn()
      const prefs = load({ ...withInterface('en0'), yargFallbackCueTimeMs: 77 }, onCorruptRecovery)

      expect(prefs.sacnConfig?.networkInterface).toBe('10.0.0.5')
      expect(prefs.yargFallbackCueTimeMs).toBe(77)
      expect(onCorruptRecovery.mock.calls).toEqual([
        [
          expect.objectContaining({
            reason: 'adjusted',
            message: 'Adjusted: sacnConfig.networkInterface',
          }),
        ],
      ])
    })

    it('reports an interface it puts back to the system choice', () => {
      const onCorruptRecovery = jest.fn()
      const prefs = load(withInterface('en9'), onCorruptRecovery)

      expect(prefs.sacnConfig?.networkInterface).toBe('')
      expect(onCorruptRecovery).toHaveBeenCalledWith(
        expect.objectContaining({
          reason: 'repaired',
          message: 'Reset to default: sacnConfig.networkInterface',
        }),
      )
    })
  })
})
