import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

const mockGetPath = jest.fn()
jest.mock('electron', () => ({
  app: { getPath: (n: string) => mockGetPath(n) },
}))

import { PreferencesConfigFile } from '../PreferencesConfigFile'
import { isPlainObject } from '../../../shared/plainObject'
import { DEFAULT_PREFERENCES, normalizeNoticePrefs } from '../configurationDefaults'
import { DEFAULT_AUDIO_CONFIG } from '../../../photonics-dmx/listeners/Audio'
import { createDefaultCueDomains } from '../cueDomainTypes'
import { normalizeLagCompensationMs } from '../../../shared/lagCompensation'
import { reconcileEnabledGroups } from '../../../main/controllers/cueGroupReconcile'
import { validatePreferencesSave } from '../../../main/ipc/validation/prefsSaveValidation'
import { validateSenderEnablePayload } from '../../../main/ipc/validation/senderValidation'
import { DEFAULT_AUDIO_GAME_MODE } from '../../../photonics-dmx/listeners/Audio/AudioTypes'

const ALPHA7_USER = path.join(
  __dirname,
  '../../../photonics-dmx/tests/historical/v0.7.0-alpha.7-user',
)

/** The group ids of the YARG lighting libraries this build ships. */
function shippedYargGroups(): string[] {
  const dir = path.join(__dirname, '../../../../resources/defaults/node-data/cues/yarg')
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .map((name) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf-8')) as unknown)
    .filter(
      (file): file is { group: { id: string } } => isPlainObject(file) && isPlainObject(file.group),
    )
    .map((file) => file.group.id)
}

const createdDirs: string[] = []

function freshAppData(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'photonics-prefs-'))
  createdDirs.push(dir)
  mockGetPath.mockImplementation((name: string) => (name === 'appData' ? dir : os.tmpdir()))
  return dir
}

function seedPrefs(appData: string, version: number, data: unknown): void {
  const configDir = path.join(appData, 'Photonics.rocks')
  fs.mkdirSync(configDir, { recursive: true })
  fs.writeFileSync(path.join(configDir, 'prefs.json'), JSON.stringify({ version, data }))
}

afterAll(() => {
  for (const d of createdDirs) {
    fs.rmSync(d, { recursive: true, force: true })
  }
})

describe('PreferencesConfigFile upgrade path', () => {
  it('resets one wrong-typed value silently and keeps the rest of the file', () => {
    const appData = freshAppData()
    seedPrefs(appData, 8, { ...DEFAULT_PREFERENCES, yargFallbackCueTimeMs: 77, clockRate: 'fast' })

    const onCorruptRecovery = jest.fn()
    const prefs = new PreferencesConfigFile({ onCorruptRecovery }).get()

    expect(prefs.clockRate).toBe(DEFAULT_PREFERENCES.clockRate)
    expect(prefs.yargFallbackCueTimeMs).toBe(77)
    expect(onCorruptRecovery).not.toHaveBeenCalled()
    const files = fs.readdirSync(path.join(appData, 'Photonics.rocks'))
    expect(files.filter((f) => f.includes('.corrupt-'))).toEqual([])
  })

  it('loads an audio idle colour and brightness this build does not know as the defaults', () => {
    const appData = freshAppData()
    const idleDetection = {
      ...DEFAULT_AUDIO_CONFIG.idleDetection,
      thresholdPct: 35,
      idleColor: 'mauve',
      idleBrightness: 'blinding',
    }
    seedPrefs(appData, 8, {
      ...DEFAULT_PREFERENCES,
      audioConfig: { ...DEFAULT_AUDIO_CONFIG, sensitivity: 4, idleDetection },
    })

    const onCorruptRecovery = jest.fn()
    const prefs = new PreferencesConfigFile({ onCorruptRecovery }).get()

    expect(prefs.audioConfig?.idleDetection).toEqual({
      ...DEFAULT_AUDIO_CONFIG.idleDetection,
      thresholdPct: 35,
    })
    expect(prefs.audioConfig?.sensitivity).toBe(4)
    expect(onCorruptRecovery).not.toHaveBeenCalled()
  })

  it('loads each stored audio setting the IPC checks refuse as its default', () => {
    const appData = freshAppData()
    seedPrefs(appData, 8, {
      ...DEFAULT_PREFERENCES,
      audioConfig: {
        ...DEFAULT_AUDIO_CONFIG,
        sensitivity: 4,
        fftSize: 3000,
        smoothing: null,
        idleDetection: { thresholdPct: 35, minIdleSeconds: 9000 },
      },
    })

    const onCorruptRecovery = jest.fn()
    const prefs = new PreferencesConfigFile({ onCorruptRecovery }).get()

    expect(prefs.audioConfig?.fftSize).toBe(DEFAULT_AUDIO_CONFIG.fftSize)
    expect(prefs.audioConfig?.smoothing).toEqual(DEFAULT_AUDIO_CONFIG.smoothing)
    expect(prefs.audioConfig?.sensitivity).toBe(4)
    expect(prefs.audioConfig?.idleDetection).toEqual({
      thresholdPct: 35,
      minIdleSeconds: DEFAULT_AUDIO_CONFIG.idleDetection.minIdleSeconds,
    })
    expect(onCorruptRecovery).not.toHaveBeenCalled()
  })

  it('migrates a stored v5 file (four domains) without corrupt-recovery and seeds rb3', () => {
    const appData = freshAppData()
    const all = createDefaultCueDomains()
    seedPrefs(appData, 5, {
      ...DEFAULT_PREFERENCES,
      yargFallbackCueTimeMs: 77,
      cueDomains: {
        yarg: { ...all.yarg, enabledGroups: ['stagekit', 'mine'] },
        audio: all.audio,
        yargMotion: all.yargMotion,
        audioMotion: all.audioMotion,
      },
    })

    const onCorruptRecovery = jest.fn()
    const prefs = new PreferencesConfigFile({ onCorruptRecovery }).get()

    expect(onCorruptRecovery).not.toHaveBeenCalled()
    expect(prefs.yargFallbackCueTimeMs).toBe(77)
    expect(prefs.cueDomains.yarg.enabledGroups).toEqual(['stagekit', 'mine'])
    expect(prefs.cueDomains.rb3).toBeDefined()
    expect(prefs.cueDomains.rb3Motion).toBeDefined()
  })

  it('loads a stored clock rate slower than the window as the slowest in it, silently', () => {
    const appData = freshAppData()
    seedPrefs(appData, 8, { ...DEFAULT_PREFERENCES, clockRate: 100, yargFallbackCueTimeMs: 12 })

    const onCorruptRecovery = jest.fn()
    const prefs = new PreferencesConfigFile({ onCorruptRecovery }).get()

    expect(onCorruptRecovery).not.toHaveBeenCalled()
    expect(prefs.clockRate).toBe(50)
    expect(prefs.yargFallbackCueTimeMs).toBe(12)
  })

  it('loads a stored audio game mode duration outside 1-600 s as the default range, silently', () => {
    const appData = freshAppData()
    seedPrefs(appData, 8, {
      ...DEFAULT_PREFERENCES,
      yargFallbackCueTimeMs: 21,
      audioGameMode: { enabled: true, cueDurationMin: 0.001, cueDurationMax: 601 },
    })

    const onCorruptRecovery = jest.fn()
    const prefs = new PreferencesConfigFile({ onCorruptRecovery }).get()

    expect(onCorruptRecovery).not.toHaveBeenCalled()
    expect(prefs.audioGameMode).toEqual({ enabled: true, cueDurationMin: 5, cueDurationMax: 20 })
    expect(prefs.yargFallbackCueTimeMs).toBe(21)
  })

  it('loads a stored sACN universe the protocol does not define as the lowest one it does, silently', () => {
    const appData = freshAppData()
    seedPrefs(appData, 8, {
      ...DEFAULT_PREFERENCES,
      yargFallbackCueTimeMs: 33,
      sacnConfig: { ...DEFAULT_PREFERENCES.sacnConfig, universe: 0 },
    })

    const onCorruptRecovery = jest.fn()
    const prefs = new PreferencesConfigFile({ onCorruptRecovery }).get()

    expect(onCorruptRecovery).not.toHaveBeenCalled()
    expect(prefs.sacnConfig?.universe).toBe(1)
    expect(prefs.yargFallbackCueTimeMs).toBe(33)
  })

  it('loads an alpha.7 Art-Net Universe above 15 as an address the enable and the save take', () => {
    const appData = freshAppData()
    const stored = JSON.parse(fs.readFileSync(path.join(ALPHA7_USER, 'prefs.json'), 'utf-8'))
    stored.data.artNetConfig = { ...stored.data.artNetConfig, subnet: 0, subuni: 0, universe: 20 }
    seedPrefs(appData, stored.version, stored.data)

    const { artNetConfig } = new PreferencesConfigFile().get()

    expect(artNetConfig).toEqual(expect.objectContaining({ net: 0, subnet: 1, universe: 4 }))
    expect(validateSenderEnablePayload({ sender: 'artnet', ...artNetConfig }).ok).toBe(true)
    const host = { artNetConfig: { ...artNetConfig, host: '10.0.0.5' } }
    expect(validatePreferencesSave(host, () => DEFAULT_AUDIO_GAME_MODE).ok).toBe(true)
  })

  it("loads an alpha.7 user's Art-Net Sub Universe as Subnet and Universe, silently", () => {
    const appData = freshAppData()
    const stored = JSON.parse(fs.readFileSync(path.join(ALPHA7_USER, 'prefs.json'), 'utf-8'))
    seedPrefs(appData, stored.version, stored.data)

    const onCorruptRecovery = jest.fn()
    const { artNetConfig } = new PreferencesConfigFile({ onCorruptRecovery }).get()

    expect(artNetConfig).toEqual(expect.objectContaining({ net: 0, subnet: 0, universe: 3 }))
    expect(artNetConfig).not.toHaveProperty('subuni')
    expect(onCorruptRecovery).not.toHaveBeenCalled()
  })

  it('seeds cue domains missing from a same-version file instead of wiping it', () => {
    const appData = freshAppData()
    const all = createDefaultCueDomains()
    // A current-version file written before a domain was added to CUE_DOMAINS: rb3/rb3Motion
    // absent. Without load-time seeding the AJV required-check would fail and corrupt-recovery
    // would wipe prefs.
    seedPrefs(appData, 8, {
      ...DEFAULT_PREFERENCES,
      yargFallbackCueTimeMs: 55,
      cueDomains: {
        yarg: { ...all.yarg, enabledGroups: ['stagekit', 'mine'] },
        audio: all.audio,
        yargMotion: all.yargMotion,
        audioMotion: all.audioMotion,
      },
    })

    const onCorruptRecovery = jest.fn()
    const prefs = new PreferencesConfigFile({ onCorruptRecovery }).get()

    expect(onCorruptRecovery).not.toHaveBeenCalled()
    expect(prefs.yargFallbackCueTimeMs).toBe(55)
    expect(prefs.cueDomains.yarg.enabledGroups).toEqual(['stagekit', 'mine'])
    expect(prefs.cueDomains.rb3).toBeDefined()
    expect(prefs.cueDomains.rb3Motion).toBeDefined()
  })

  it('enables the shipped Stage Kit group in a YARG domain whose enabled groups are reset', () => {
    const appData = freshAppData()
    const shipped = shippedYargGroups()
    const all = createDefaultCueDomains()
    seedPrefs(appData, 8, {
      ...DEFAULT_PREFERENCES,
      cueDomains: { ...all, yarg: { ...all.yarg, enabledGroups: 'all', knownGroups: shipped } },
    })

    const { yarg } = new PreferencesConfigFile().get().cueDomains
    const reconciled = reconcileEnabledGroups(yarg.enabledGroups, yarg.knownGroups, shipped)

    expect(reconciled.active).toEqual(['yarg-stagekit'])
  })

  it('completes a half-written cue domain instead of wiping the file', () => {
    const appData = freshAppData()
    const all = createDefaultCueDomains()
    // A domain present but short of knownGroups and disabledCues, which a write interrupted part
    // way or a hand edit leaves behind. The AJV required-check runs per domain, so without
    // load-time repair this one domain costs the user every setting in the file.
    seedPrefs(appData, 8, {
      ...DEFAULT_PREFERENCES,
      clockRate: 42,
      cueDomains: { ...all, rb3Motion: { enabledGroups: ['mine'] } },
    })

    const onCorruptRecovery = jest.fn()
    const prefs = new PreferencesConfigFile({ onCorruptRecovery }).get()

    expect(onCorruptRecovery).not.toHaveBeenCalled()
    expect(prefs.clockRate).toBe(42)
    expect(prefs.cueDomains.rb3Motion.enabledGroups).toEqual(['mine'])
    expect(prefs.cueDomains.rb3Motion.knownGroups).toEqual([])
    expect(prefs.cueDomains.rb3Motion.disabledCues).toEqual({})
  })

  it('keeps only the Preferred Cue List entries it can, and the rest of the file', () => {
    const appData = freshAppData()
    const all = createDefaultCueDomains()
    seedPrefs(appData, 8, {
      ...DEFAULT_PREFERENCES,
      clockRate: 43,
      cueDomains: {
        ...all,
        yarg: {
          ...all.yarg,
          preferredCueList: [
            { cueType: 'Chorus', groupId: 'a', percent: 60 },
            { cueType: 'Chorus', groupId: 'b', percent: 50 },
            { cueType: 'Verse', groupId: 'a', percent: 'lots' },
            { cueType: 'Verse', groupId: 'b', percent: 20 },
          ],
        },
        rb3: { ...all.rb3, preferredCueList: 'none' },
      },
    })

    const onCorruptRecovery = jest.fn()
    const prefs = new PreferencesConfigFile({ onCorruptRecovery }).get()

    expect(onCorruptRecovery).not.toHaveBeenCalled()
    expect(prefs.clockRate).toBe(43)
    expect(prefs.cueDomains.yarg.preferredCueList).toEqual([
      { cueType: 'Chorus', groupId: 'a', percent: 60 },
      { cueType: 'Verse', groupId: 'b', percent: 20 },
    ])
    expect(prefs.cueDomains.rb3.preferredCueList).toBeUndefined()
  })

  it('keeps only the group weights it can, and the rest of the file', () => {
    const appData = freshAppData()
    const all = createDefaultCueDomains()
    seedPrefs(appData, 8, {
      ...DEFAULT_PREFERENCES,
      clockRate: 43,
      cueDomains: {
        ...all,
        yarg: { ...all.yarg, groupWeights: { a: 80, b: 101, c: 'lots', d: 0 } },
        audioMotion: { ...all.audioMotion, groupWeights: 'heavy' },
      },
    })

    const onCorruptRecovery = jest.fn()
    const prefs = new PreferencesConfigFile({ onCorruptRecovery }).get()

    expect(onCorruptRecovery).not.toHaveBeenCalled()
    expect(prefs.clockRate).toBe(43)
    expect(prefs.cueDomains.yarg.groupWeights).toEqual({ a: 80, d: 0 })
    expect(prefs.cueDomains.audioMotion.groupWeights).toBeUndefined()
  })

  it('loads a same-version file that predates whiteChannelMixMode without wiping it', () => {
    const appData = freshAppData()
    const { whiteChannelMixMode: _omitted, ...withoutKey } = DEFAULT_PREFERENCES
    seedPrefs(appData, 8, { ...withoutKey, yargFallbackCueTimeMs: 77 })

    const onCorruptRecovery = jest.fn()
    const prefs = new PreferencesConfigFile({ onCorruptRecovery }).get()

    expect(onCorruptRecovery).not.toHaveBeenCalled()
    expect(prefs.yargFallbackCueTimeMs).toBe(77)
    expect(prefs.whiteChannelMixMode).toBeUndefined()
  })

  it('loads a same-version file that predates venuePostProcessingEnabled without wiping it', () => {
    const appData = freshAppData()
    const { venuePostProcessingEnabled: _omitted, ...withoutKey } = DEFAULT_PREFERENCES
    seedPrefs(appData, 8, { ...withoutKey, yargFallbackCueTimeMs: 88 })

    const onCorruptRecovery = jest.fn()
    const prefs = new PreferencesConfigFile({ onCorruptRecovery }).get()

    expect(onCorruptRecovery).not.toHaveBeenCalled()
    expect(prefs.yargFallbackCueTimeMs).toBe(88)
    expect(prefs.venuePostProcessingEnabled).toBeUndefined()
  })

  it('loads a same-version file that predates the blackout shortcut without wiping it', () => {
    const appData = freshAppData()
    const {
      blackoutShortcutKey: _omittedKey,
      blackoutShortcutScope: _omittedScope,
      ...withoutKeys
    } = DEFAULT_PREFERENCES
    seedPrefs(appData, 8, { ...withoutKeys, yargFallbackCueTimeMs: 99 })

    const onCorruptRecovery = jest.fn()
    const prefs = new PreferencesConfigFile({ onCorruptRecovery }).get()

    expect(onCorruptRecovery).not.toHaveBeenCalled()
    expect(prefs.yargFallbackCueTimeMs).toBe(99)
    // Optional keys stay absent rather than being seeded, so every reader defaults for itself.
    expect(prefs.blackoutShortcutKey).toBeUndefined()
    expect(prefs.blackoutShortcutScope).toBeUndefined()
  })

  it('loads a same-version file that predates lag compensation without wiping it', () => {
    const appData = freshAppData()
    const {
      videoLagCompensationMs: _omittedVideo,
      audioLagCompensationMs: _omittedAudio,
      ...withoutKey
    } = DEFAULT_PREFERENCES
    seedPrefs(appData, 8, { ...withoutKey, yargFallbackCueTimeMs: 97 })

    const onCorruptRecovery = jest.fn()
    const prefs = new PreferencesConfigFile({ onCorruptRecovery }).get()

    expect(onCorruptRecovery).not.toHaveBeenCalled()
    expect(prefs.yargFallbackCueTimeMs).toBe(97)
    // Optional keys stay absent rather than being seeded, so every reader defaults for itself.
    expect(prefs.videoLagCompensationMs).toBeUndefined()
    expect(prefs.audioLagCompensationMs).toBeUndefined()
  })

  it('loads a same-version file that predates notices with the notice defaults', () => {
    const appData = freshAppData()
    const { notices: _omitted, ...withoutKey } = DEFAULT_PREFERENCES
    seedPrefs(appData, 8, { ...withoutKey, yargFallbackCueTimeMs: 95 })

    const onCorruptRecovery = jest.fn()
    const prefs = new PreferencesConfigFile({ onCorruptRecovery }).get()

    expect(onCorruptRecovery).not.toHaveBeenCalled()
    expect(prefs.yargFallbackCueTimeMs).toBe(95)
    expect(normalizeNoticePrefs(prefs.notices)).toEqual({
      enabled: true,
      permissionAnswered: false,
      dismissedIds: [],
      lastCheckedAt: null,
    })
  })

  it('resets only the stored notice fields the schema rejects, silently, and keeps the rest', () => {
    const appData = freshAppData()
    seedPrefs(appData, 8, {
      ...DEFAULT_PREFERENCES,
      cueConsistencyWindow: 1234,
      notices: { enabled: 'yes', permissionAnswered: 1, dismissedIds: [1, 2, 3], lastCheckedAt: 5 },
    })

    const onCorruptRecovery = jest.fn()
    const prefs = new PreferencesConfigFile({ onCorruptRecovery }).get()

    expect(onCorruptRecovery).not.toHaveBeenCalled()
    expect(prefs.cueConsistencyWindow).toBe(1234)
    expect(prefs.notices).toEqual({
      enabled: true,
      permissionAnswered: false,
      dismissedIds: [1, 2, 3],
      lastCheckedAt: null,
    })
  })

  it('resets stored dismissed notice ids that are not a list and keeps the notice choice', () => {
    const appData = freshAppData()
    seedPrefs(appData, 8, {
      ...DEFAULT_PREFERENCES,
      notices: { enabled: false, dismissedIds: 'none', lastCheckedAt: null },
    })

    const prefs = new PreferencesConfigFile().get()

    expect(prefs.notices).toEqual({ enabled: false, dismissedIds: [], lastCheckedAt: null })
  })

  it('drops only the stored dismissed notice ids that are not notice ids, silently', () => {
    const appData = freshAppData()
    const lastCheckedAt = '2026-10-01T00:00:00.000Z'
    seedPrefs(appData, 8, {
      ...DEFAULT_PREFERENCES,
      notices: { enabled: false, dismissedIds: [3, 1.5, 0, 'x', 8], lastCheckedAt },
    })

    const onCorruptRecovery = jest.fn()
    const prefs = new PreferencesConfigFile({ onCorruptRecovery }).get()

    expect(prefs.notices).toEqual({ enabled: false, dismissedIds: [3, 8], lastCheckedAt })
    expect(onCorruptRecovery).not.toHaveBeenCalled()
  })

  it('keeps the rest of a file whose stored lag compensation is unusable', () => {
    // The key is deliberately not declared to the schema, so a hand-edited value cannot send the
    // whole file to corrupt-recovery. Readers normalize it instead.
    const appData = freshAppData()
    seedPrefs(appData, 8, {
      ...DEFAULT_PREFERENCES,
      yargFallbackCueTimeMs: 96,
      videoLagCompensationMs: 'fast' as unknown as number,
    })

    const onCorruptRecovery = jest.fn()
    const prefs = new PreferencesConfigFile({ onCorruptRecovery }).get()

    expect(onCorruptRecovery).not.toHaveBeenCalled()
    expect(prefs.yargFallbackCueTimeMs).toBe(96)
    expect(normalizeLagCompensationMs(prefs.videoLagCompensationMs)).toBe(0)
  })

  it('moves a stored v6 direct-mode file onto RB3 cue mode and keeps the rest', () => {
    const appData = freshAppData()
    seedPrefs(appData, 6, {
      ...DEFAULT_PREFERENCES,
      yargFallbackCueTimeMs: 64,
      rb3Prefs: { processingMode: 'direct' },
    })

    const onCorruptRecovery = jest.fn()
    const prefs = new PreferencesConfigFile({ onCorruptRecovery }).get()

    expect(onCorruptRecovery).not.toHaveBeenCalled()
    expect(prefs.rb3Prefs?.processingMode).toBe('cue')
    expect(prefs.yargFallbackCueTimeMs).toBe(64)
  })

  it('keeps the direct mode a user chose in a stored v7 file, launch after launch', () => {
    const appData = freshAppData()
    seedPrefs(appData, 7, {
      ...DEFAULT_PREFERENCES,
      yargFallbackCueTimeMs: 65,
      rb3Prefs: { processingMode: 'direct' },
    })

    const onCorruptRecovery = jest.fn()
    const first = new PreferencesConfigFile({ onCorruptRecovery }).get()
    const second = new PreferencesConfigFile({ onCorruptRecovery }).get()

    expect(onCorruptRecovery).not.toHaveBeenCalled()
    expect(first.rb3Prefs?.processingMode).toBe('direct')
    expect(second.rb3Prefs?.processingMode).toBe('direct')
    expect(second.yargFallbackCueTimeMs).toBe(65)
  })

  it('moves a stored v8 window at the old default onto the new one', () => {
    const appData = freshAppData()
    seedPrefs(appData, 8, {
      ...DEFAULT_PREFERENCES,
      cueConsistencyWindow: 10000,
      yargFallbackCueTimeMs: 66,
    })

    const onCorruptRecovery = jest.fn()
    const prefs = new PreferencesConfigFile({ onCorruptRecovery }).get()

    expect(onCorruptRecovery).not.toHaveBeenCalled()
    expect(prefs.cueConsistencyWindow).toBe(2500)
    expect(prefs.yargFallbackCueTimeMs).toBe(66)
  })

  it('keeps a 10000 ms window a user sets after the move, launch after launch', () => {
    const appData = freshAppData()
    seedPrefs(appData, 9, { ...DEFAULT_PREFERENCES, cueConsistencyWindow: 10000 })

    const first = new PreferencesConfigFile().get()
    const second = new PreferencesConfigFile().get()

    expect(first.cueConsistencyWindow).toBe(10000)
    expect(second.cueConsistencyWindow).toBe(10000)
  })

  it('moves a stored v9 lifetime at the old off value onto the new default', async () => {
    const appData = freshAppData()
    seedPrefs(appData, 9, {
      ...DEFAULT_PREFERENCES,
      yargCueMaxLifetimeMs: 0,
      yargFallbackCueTimeMs: 67,
    })

    const onCorruptRecovery = jest.fn()
    const config = new PreferencesConfigFile({ onCorruptRecovery })
    await config.settled()

    expect(onCorruptRecovery).not.toHaveBeenCalled()
    expect(config.get().yargCueMaxLifetimeMs).toBe(15000)
    expect(config.get().yargFallbackCueTimeMs).toBe(67)
    const file = path.join(appData, 'Photonics.rocks', 'prefs.json')
    const stored: unknown = JSON.parse(fs.readFileSync(file, 'utf-8'))
    expect(stored).toMatchObject({ version: 11, data: { yargCueMaxLifetimeMs: 15000 } })
  })

  it('keeps a lifetime a stored v9 file sets to something other than off', () => {
    const appData = freshAppData()
    seedPrefs(appData, 9, { ...DEFAULT_PREFERENCES, yargCueMaxLifetimeMs: 30000 })

    const prefs = new PreferencesConfigFile().get()

    expect(prefs.yargCueMaxLifetimeMs).toBe(30000)
  })

  it('keeps a lifetime a user turns off after the move, launch after launch', () => {
    const appData = freshAppData()
    seedPrefs(appData, 10, { ...DEFAULT_PREFERENCES, yargCueMaxLifetimeMs: 0 })

    const first = new PreferencesConfigFile().get()
    const second = new PreferencesConfigFile().get()

    expect(first.yargCueMaxLifetimeMs).toBe(0)
    expect(second.yargCueMaxLifetimeMs).toBe(0)
  })

  it('moves a stored v10 High brightness at the old default onto the new one', async () => {
    const appData = freshAppData()
    seedPrefs(appData, 10, {
      ...DEFAULT_PREFERENCES,
      brightness: { low: 30, medium: 90, high: 180, max: 240 },
    })

    const onCorruptRecovery = jest.fn()
    const config = new PreferencesConfigFile({ onCorruptRecovery })
    await config.settled()

    expect(onCorruptRecovery).not.toHaveBeenCalled()
    expect(config.get().brightness).toEqual({ low: 30, medium: 90, high: 200, max: 240 })
    const file = path.join(appData, 'Photonics.rocks', 'prefs.json')
    const stored: unknown = JSON.parse(fs.readFileSync(file, 'utf-8'))
    expect(stored).toMatchObject({
      version: 11,
      data: { brightness: { low: 30, medium: 90, high: 200, max: 240 } },
    })
  })

  it('keeps a High brightness a stored v10 file sets to something other than 180', () => {
    const appData = freshAppData()
    seedPrefs(appData, 10, {
      ...DEFAULT_PREFERENCES,
      brightness: { ...DEFAULT_PREFERENCES.brightness!, high: 190 },
    })

    const prefs = new PreferencesConfigFile().get()

    expect(prefs.brightness?.high).toBe(190)
  })

  it('keeps a High brightness a user sets back to 180 after the move, launch after launch', () => {
    const appData = freshAppData()
    seedPrefs(appData, 11, {
      ...DEFAULT_PREFERENCES,
      brightness: { ...DEFAULT_PREFERENCES.brightness!, high: 180 },
    })

    const first = new PreferencesConfigFile().get()
    const second = new PreferencesConfigFile().get()

    expect(first.brightness?.high).toBe(180)
    expect(second.brightness?.high).toBe(180)
  })

  it('drops the two settings nothing reads from a stored v7 file and keeps the rest', async () => {
    const appData = freshAppData()
    seedPrefs(appData, 7, {
      ...DEFAULT_PREFERENCES,
      effectDebounce: 5,
      complex: false,
      cueConsistencyWindow: 4321,
    })

    const onCorruptRecovery = jest.fn()
    const config = new PreferencesConfigFile({ onCorruptRecovery })
    await config.settled()

    expect(Object.keys(config.get())).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/^(effectDebounce|complex)$/)]),
    )
    expect(config.get().cueConsistencyWindow).toBe(4321)
    expect(onCorruptRecovery).not.toHaveBeenCalled()
    const file = path.join(appData, 'Photonics.rocks', 'prefs.json')
    const stored: unknown = JSON.parse(fs.readFileSync(file, 'utf-8'))
    expect(stored).toMatchObject({ version: 11, data: { cueConsistencyWindow: 4321 } })
    expect(isPlainObject(stored) && stored.data).not.toHaveProperty('effectDebounce')
    expect(isPlainObject(stored) && stored.data).not.toHaveProperty('complex')
  })

  it('migrates a stored v4 file end-to-end without throwing or recovering', () => {
    const appData = freshAppData()
    const all = createDefaultCueDomains()
    seedPrefs(appData, 4, {
      ...DEFAULT_PREFERENCES,
      yargFallbackCueTimeMs: 21,
      cueDomains: {
        yarg: all.yarg,
        audio: all.audio,
        yargMotion: all.yargMotion,
        audioMotion: all.audioMotion,
      },
    })

    const onCorruptRecovery = jest.fn()
    const prefs = new PreferencesConfigFile({ onCorruptRecovery }).get()

    expect(onCorruptRecovery).not.toHaveBeenCalled()
    expect(prefs.yargFallbackCueTimeMs).toBe(21)
    expect(prefs.cueDomains.rb3).toBeDefined()
    expect(prefs.cueDomains.rb3Motion).toBeDefined()
  })
})

describe('PreferencesConfigFile required-key seeding', () => {
  it.each(['clockRate', 'cueConsistencyWindow'] as const)(
    'seeds a same-version file missing %s instead of wiping it',
    (missingKey) => {
      const appData = freshAppData()
      const stored: Record<string, unknown> = {
        ...DEFAULT_PREFERENCES,
        yargFallbackCueTimeMs: 91,
        cueDomains: createDefaultCueDomains(),
      }
      delete stored[missingKey]
      seedPrefs(appData, 8, stored)

      const onCorruptRecovery = jest.fn()
      const prefs = new PreferencesConfigFile({ onCorruptRecovery }).get()

      expect(onCorruptRecovery).not.toHaveBeenCalled()
      expect(prefs[missingKey]).toEqual(DEFAULT_PREFERENCES[missingKey])
      // Everything else the file carried survives.
      expect(prefs.yargFallbackCueTimeMs).toBe(91)
    },
  )

  it('keeps a stored value that happens to match nothing in the defaults', () => {
    const appData = freshAppData()
    seedPrefs(appData, 8, {
      ...DEFAULT_PREFERENCES,
      clockRate: 7,
      cueDomains: createDefaultCueDomains(),
    })

    const prefs = new PreferencesConfigFile().get()

    expect(prefs.clockRate).toBe(7)
  })
})

/** The paths under `value` that hold one of the objects or arrays inside DEFAULT_PREFERENCES. */
function pathsSharedWithDefaults(value: unknown): string[] {
  const defaults = new Set<unknown>()
  const collect = (node: unknown): void => {
    if (typeof node !== 'object' || node === null) return
    defaults.add(node)
    Object.values(node).forEach(collect)
  }
  collect(DEFAULT_PREFERENCES)
  const shared: string[] = []
  const walk = (node: unknown, at: string): void => {
    if (typeof node !== 'object' || node === null) return
    if (defaults.has(node)) shared.push(at)
    for (const [key, child] of Object.entries(node)) walk(child, `${at}.${key}`)
  }
  walk(value, 'prefs')
  return shared
}

describe('PreferencesConfigFile loaded values', () => {
  it.each([
    [
      'a same-version file missing cueDomains',
      7,
      { yargFallbackCueTimeMs: 5, complex: true, clockRate: 20, cueConsistencyWindow: 1000 },
    ],
    ['a version 3 file', 3, { yargFallbackCueTimeMs: 5, complex: true, clockRate: 20 }],
    ['a version 5 file', 5, { yargFallbackCueTimeMs: 5, complex: true, clockRate: 20 }],
  ])('share no object with the defaults after loading %s', (_, version, data) => {
    seedPrefs(freshAppData(), version, data)

    const prefs = new PreferencesConfigFile().get()

    expect(pathsSharedWithDefaults(prefs)).toEqual([])
  })
})
