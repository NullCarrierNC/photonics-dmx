import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

const mockGetPath = jest.fn()
jest.mock('electron', () => ({
  app: { getPath: (n: string) => mockGetPath(n) },
}))

import { PreferencesConfigFile } from '../PreferencesConfigFile'
import { DEFAULT_PREFERENCES } from '../configurationDefaults'
import { validatePreferencesSave } from '../../../main/ipc/validation/prefsSaveValidation'
import { isPlainObject } from '../../../shared/plainObject'
import { DEFAULT_AUDIO_GAME_MODE } from '../../../photonics-dmx/listeners/Audio/AudioTypes'
import { DEFAULT_BRIGHTNESS_LEVELS } from '../../../shared/brightnessLevels'
import { getColor, setGlobalBrightnessConfig } from '../../../photonics-dmx/helpers/dmxHelpers'

const createdDirs: string[] = []

function freshConfigDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'photonics-parity-'))
  createdDirs.push(dir)
  mockGetPath.mockImplementation((name: string) => (name === 'appData' ? dir : os.tmpdir()))
  const configDir = path.join(dir, 'Photonics.rocks')
  fs.mkdirSync(configDir, { recursive: true })
  return configDir
}

afterAll(() => {
  for (const d of createdDirs) {
    fs.rmSync(d, { recursive: true, force: true })
  }
})

/** A stored window rectangle for the window keys the defaults leave out. */
const STORED_WINDOW = { width: 800, height: 600, x: 10, y: 20 }

function getAt(root: unknown, keys: readonly string[]): unknown {
  let node = root
  for (const key of keys) {
    if (!isPlainObject(node)) return undefined
    node = node[key]
  }
  return node
}

/** Defaults with `value` at `keys`, any missing window rectangle on the way filled in. */
function prefsWith(keys: readonly string[], value: unknown): Record<string, unknown> {
  const prefs: Record<string, unknown> = Object.fromEntries(
    Object.entries(structuredClone(DEFAULT_PREFERENCES)),
  )
  let node = prefs
  keys.forEach((key, i) => {
    if (i === keys.length - 1) {
      node[key] = value
      return
    }
    const child = node[key]
    const parent: Record<string, unknown> = isPlainObject(child) ? child : { ...STORED_WINDOW }
    node[key] = parent
    node = parent
  })
  return prefs
}

/** The save payload that carries `value` at `keys`, its parent object complete. */
function payloadWith(keys: readonly string[], value: unknown): Record<string, unknown> {
  const top = keys[0]!
  return { [top]: prefsWith(keys, value)[top] }
}

function save(keys: readonly string[], value: unknown) {
  return validatePreferencesSave(payloadWith(keys, value), () => DEFAULT_AUDIO_GAME_MODE)
}

const WINDOW_KEYS = [
  'windowState',
  'cueEditorWindowState',
  'audioPreviewWindowState',
  'dmxPreviewWindowState',
] as const

const MOTION_DOMAINS = ['yargMotion', 'audioMotion', 'rb3Motion'] as const

/** Each bounded preference with a stored value outside the save's range. */
const OUT_OF_RANGE: Array<[string, unknown]> = [
  ['globalDmxPublishingRateHz', 0.001],
  ['globalDmxPublishingRateHz', 1],
  ['globalDmxPublishingRateHz', 500],
  ['cueDomains.yarg.consistencyWindowMs', 1e9],
  ['cueDomains.yarg.consistencyWindowMs', -5],
  ['cueDomains.yarg.consistencyWindowMs', 2500.6],
  ['yargFallbackCueTimeMs', -5],
  ['yargFallbackCueTimeMs', 9e9],
  ['yargCueMaxLifetimeMs', 1e12],
  ['yargCueMaxLifetimeMs', -1],
  ['brightness.high', 999],
  ['brightness.max', -3],
  ['brightness.low', 40.6],
  ...WINDOW_KEYS.flatMap(
    (key): Array<[string, unknown]> => [
      [`${key}.width`, 0],
      [`${key}.height`, -10],
      [`${key}.width`, 1e9],
    ],
  ),
  ['stageKitPrefs.yargPriority', 'garbage'],
  ...MOTION_DOMAINS.flatMap(
    (domain): Array<[string, unknown]> => [
      [`cueDomains.${domain}.probabilityPercent`, 500],
      [`cueDomains.${domain}.probabilityPercent`, -1],
      [`cueDomains.${domain}.minimumHoldMs`, -100],
      [`cueDomains.${domain}.minimumHoldMs`, 1e9],
    ],
  ),
]

/** Each bounded preference with a stored value that is not a number. */
const NOT_A_NUMBER: Array<[string, unknown]> = [
  ['globalDmxPublishingRateHz', '30'],
  ['brightness.low', '40'],
  ['brightness.max', null],
  ['cueDomains.yarg.consistencyWindowMs', '2500'],
  ...WINDOW_KEYS.flatMap(
    (key): Array<[string, unknown]> => [
      [`${key}.width`, '800'],
      [`${key}.height`, true],
    ],
  ),
]

describe('a stored bounded preference that is not a number', () => {
  it.each(NOT_A_NUMBER)('loads %s = %p as a setting the save writes', (field, stored) => {
    const keys = field.split('.')
    const top = keys[0]!
    const configDir = freshConfigDir()
    fs.writeFileSync(
      path.join(configDir, 'prefs.json'),
      JSON.stringify({ version: 14, data: { ...prefsWith(keys, stored), clockRate: 7 } }),
    )
    const onCorruptRecovery = jest.fn()

    const loaded: Record<string, unknown> = {
      ...new PreferencesConfigFile({ onCorruptRecovery }).get(),
    }

    if (loaded[top] !== undefined) {
      const saved = validatePreferencesSave({ [top]: loaded[top] }, () => DEFAULT_AUDIO_GAME_MODE)
      expect(saved.ok).toBe(true)
    }
    expect(loaded.clockRate).toBe(7)
    expect(onCorruptRecovery).not.toHaveBeenCalled()
  })

  it('loads a stored publishing rate that is not a number as the default rate', () => {
    const configDir = freshConfigDir()
    fs.writeFileSync(
      path.join(configDir, 'prefs.json'),
      JSON.stringify({ version: 14, data: prefsWith(['globalDmxPublishingRateHz'], '30') }),
    )

    const prefs = new PreferencesConfigFile().get()

    expect(prefs.globalDmxPublishingRateHz).toBe(DEFAULT_PREFERENCES.globalDmxPublishingRateHz)
  })

  it('loads a brightness level that is not a number as its default and keeps the others', () => {
    const configDir = freshConfigDir()
    const brightness = { low: '40', medium: 90, high: 200, max: 240 }
    fs.writeFileSync(
      path.join(configDir, 'prefs.json'),
      JSON.stringify({ version: 14, data: prefsWith(['brightness'], brightness) }),
    )

    const prefs = new PreferencesConfigFile().get()

    expect(prefs.brightness).toEqual({ low: 40, medium: 90, high: 200, max: 240 })
  })

  it('drops the saved rect of a window whose edge is not a number and keeps the others', () => {
    const configDir = freshConfigDir()
    const data = {
      ...prefsWith(['windowState', 'width'], '800'),
      cueEditorWindowState: { ...STORED_WINDOW },
    }
    fs.writeFileSync(path.join(configDir, 'prefs.json'), JSON.stringify({ version: 14, data }))

    const prefs = new PreferencesConfigFile().get()

    expect(prefs.windowState).toBeUndefined()
    expect(prefs.cueEditorWindowState).toEqual(STORED_WINDOW)
  })
})

describe('a stored brightness entry missing a level or not an object', () => {
  afterEach(() => {
    setGlobalBrightnessConfig({ ...DEFAULT_BRIGHTNESS_LEVELS })
  })

  it.each<[string, unknown, Record<string, unknown>]>([
    [
      'missing High',
      { low: 30, medium: 90, max: 240 },
      { low: 30, medium: 90, high: 200, max: 240 },
    ],
    ['empty', {}, { ...DEFAULT_BRIGHTNESS_LEVELS }],
    [
      'missing High with Low not a number',
      { low: '30', medium: 90, max: 240 },
      { low: 40, medium: 90, high: 200, max: 240 },
    ],
    [
      'missing Max with High out of range',
      { low: 30, medium: 90, high: 999 },
      { low: 30, medium: 90, high: 255, max: 255 },
    ],
    ['a string', 'bright', { ...DEFAULT_BRIGHTNESS_LEVELS }],
    ['an array', [40, 100, 200, 255], { ...DEFAULT_BRIGHTNESS_LEVELS }],
    ['null', null, { ...DEFAULT_BRIGHTNESS_LEVELS }],
  ])(
    'loads a brightness entry %s with defaults for what it lacks and writes it back',
    async (_, stored, expected) => {
      const configDir = freshConfigDir()
      const file = path.join(configDir, 'prefs.json')
      const data = { ...prefsWith(['brightness'], stored), clockRate: 7 }
      fs.writeFileSync(file, JSON.stringify({ version: 14, data }))
      const onCorruptRecovery = jest.fn()

      const config = new PreferencesConfigFile({ onCorruptRecovery })
      const prefs = config.get()

      expect(prefs.brightness).toEqual(expected)
      expect(prefs.clockRate).toBe(7)
      expect(save(['brightness'], prefs.brightness).ok).toBe(true)
      setGlobalBrightnessConfig(prefs.brightness!)
      for (const level of ['low', 'medium', 'high', 'max'] as const) {
        expect(getColor('red', level).intensity).toBe(expected[level])
      }
      await config.settled()
      const onDisk: unknown = JSON.parse(fs.readFileSync(file, 'utf-8'))
      expect(getAt(onDisk, ['data', 'brightness'])).toEqual(expected)
      expect(onCorruptRecovery).not.toHaveBeenCalled()
    },
  )

  it('leaves a file with every brightness level stored as it was written', async () => {
    const configDir = freshConfigDir()
    const file = path.join(configDir, 'prefs.json')
    const brightness = { low: 30, medium: 90, high: 180, max: 240 }
    const text = JSON.stringify({ version: 14, data: prefsWith(['brightness'], brightness) })
    fs.writeFileSync(file, text)

    const config = new PreferencesConfigFile()
    await config.settled()

    expect(config.get().brightness).toEqual(brightness)
    expect(fs.readFileSync(file, 'utf-8')).toBe(text)
  })
})

describe('a stored preference outside the range the save holds it to', () => {
  it.each(OUT_OF_RANGE)('loads %s = %p as a value the save writes', (field, stored) => {
    const keys = field.split('.')
    const configDir = freshConfigDir()
    fs.writeFileSync(
      path.join(configDir, 'prefs.json'),
      JSON.stringify({ version: 14, data: prefsWith(keys, stored) }),
    )
    const onCorruptRecovery = jest.fn()

    const loaded = getAt(new PreferencesConfigFile({ onCorruptRecovery }).get(), keys)

    const savedRaw = save(keys, stored)
    if (savedRaw.ok) {
      expect(loaded).toEqual(getAt(savedRaw.value, keys))
    } else {
      const savedLoaded = save(keys, loaded)
      expect(savedLoaded.ok && getAt(savedLoaded.value, keys)).toEqual(loaded)
    }
    expect(onCorruptRecovery).not.toHaveBeenCalled()
  })

  it.each([
    ['globalDmxPublishingRateHz', 1, 10],
    ['cueDomains.yarg.consistencyWindowMs', 1e9, 2500],
    ['brightness.max', -3, 0],
    ['windowState.height', -10, 1],
    ['stageKitPrefs.yargPriority', 'garbage', 'random'],
    ['cueDomains.yargMotion.probabilityPercent', 500, 100],
  ])('loads %s = %p as %p and writes it back to the file', (field, stored, expected) => {
    const keys = field.split('.')
    const configDir = freshConfigDir()
    const file = path.join(configDir, 'prefs.json')
    fs.writeFileSync(file, JSON.stringify({ version: 14, data: prefsWith(keys, stored) }))

    const config = new PreferencesConfigFile()

    expect(getAt(config.get(), keys)).toEqual(expected)
    return config.settled().then(() => {
      const onDisk: unknown = JSON.parse(fs.readFileSync(file, 'utf-8'))
      expect(getAt(onDisk, ['data', ...keys])).toEqual(expected)
    })
  })

  it('leaves a file whose bounded preferences are all in range as it was written', async () => {
    const configDir = freshConfigDir()
    const file = path.join(configDir, 'prefs.json')
    const text = JSON.stringify({
      version: 14,
      data: prefsWith(['windowState'], { ...STORED_WINDOW }),
    })
    fs.writeFileSync(file, text)

    const config = new PreferencesConfigFile()
    await config.settled()

    expect(fs.readFileSync(file, 'utf-8')).toBe(text)
  })
})
