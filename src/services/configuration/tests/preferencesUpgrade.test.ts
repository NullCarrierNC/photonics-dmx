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
import {
  consistencyWindowOf,
  createDefaultCueDomains,
  type CueDomain,
  type CueDomainPrefs,
} from '../cueDomainTypes'
import { normalizeLagCompensationMs } from '../../../shared/lagCompensation'
import { reconcileEnabledGroups } from '../../../main/controllers/cueGroupReconcile'
import { validatePreferencesSave } from '../../../main/ipc/validation/prefsSaveValidation'
import { validateSenderEnablePayload } from '../../../main/ipc/validation/senderValidation'
import { DEFAULT_AUDIO_GAME_MODE } from '../../../photonics-dmx/listeners/Audio/AudioTypes'
import {
  alpha7PrefsErrors,
  alpha7SavedPrefs,
} from '../../../main/tests/helpers/previousReleasePrefs'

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
    .map((name): unknown => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf-8')))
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

/** Cue domains as files before settings version 14 stored them, with no consistency window. */
function v13WindowlessDomains(): Record<CueDomain, CueDomainPrefs> {
  const all = createDefaultCueDomains()
  const { consistencyWindowMs: _y, ...yarg } = all.yarg
  return { ...all, yarg }
}

/** The shipped defaults as a file before settings version 14 stored them. */
function defaultsBeforeV14(): Record<string, unknown> {
  return { ...DEFAULT_PREFERENCES, cueDomains: v13WindowlessDomains() }
}

/** Settings a user may choose that a one-time migration also moves. */
const USER_CHOICES = {
  rb3Prefs: { processingMode: 'direct' as const },
  cueConsistencyWindow: 10000,
  yargCueMaxLifetimeMs: 0,
}

/**
 * Those settings, with a High of 180, as a file stored at `version` loads them. From v14 the YARG
 * lighting domain stores its own window, so a v14 file keeps the default window that domain carries
 * and the top-level one does not move it.
 */
function choicesAfter(version: number): Record<string, unknown> {
  return {
    rb3Mode: version < 7 ? 'cue' : 'direct',
    window: version < 9 ? 2500 : version < 14 ? 10000 : 2500,
    lifetime: version < 10 ? 15000 : 0,
    high: version < 11 ? 200 : 180,
  }
}

/** The prefs.json the build left in `appData`. */
function storedPrefs(appData: string): { version?: unknown; data?: unknown } {
  const file = path.join(appData, 'Photonics.rocks', 'prefs.json')
  const stored: unknown = JSON.parse(fs.readFileSync(file, 'utf-8'))
  return isPlainObject(stored) ? stored : {}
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
      ...defaultsBeforeV14(),
      cueConsistencyWindow: 1234,
      notices: { enabled: 'yes', permissionAnswered: 1, dismissedIds: [1, 2, 3], lastCheckedAt: 5 },
    })

    const onCorruptRecovery = jest.fn()
    const prefs = new PreferencesConfigFile({ onCorruptRecovery }).get()

    expect(onCorruptRecovery).not.toHaveBeenCalled()
    expect(prefs.cueDomains.yarg.consistencyWindowMs).toBe(1234)
    expect(prefs.cueDomains.rb3.consistencyWindowMs).toBeUndefined()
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
      ...defaultsBeforeV14(),
      cueConsistencyWindow: 10000,
      yargFallbackCueTimeMs: 66,
    })

    const onCorruptRecovery = jest.fn()
    const prefs = new PreferencesConfigFile({ onCorruptRecovery }).get()

    expect(onCorruptRecovery).not.toHaveBeenCalled()
    expect(prefs.cueConsistencyWindow).toBe(2500)
    expect(prefs.cueDomains.yarg.consistencyWindowMs).toBe(2500)
    expect(prefs.yargFallbackCueTimeMs).toBe(66)
  })

  it('keeps a 10000 ms window a user sets after the move, launch after launch', () => {
    const appData = freshAppData()
    seedPrefs(appData, 9, { ...defaultsBeforeV14(), cueConsistencyWindow: 10000 })

    const first = new PreferencesConfigFile().get()
    const second = new PreferencesConfigFile().get()

    expect(first.cueDomains.yarg.consistencyWindowMs).toBe(10000)
    expect(second.cueDomains.yarg.consistencyWindowMs).toBe(10000)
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
    expect(stored).toMatchObject({ version: 14, data: { yargCueMaxLifetimeMs: 15000 } })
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
      version: 14,
      data: { brightness: { low: 30, medium: 90, high: 200, max: 240 } },
    })
  })

  it('moves a stored v10 High brightness at the old default no higher than its Max', async () => {
    const appData = freshAppData()
    seedPrefs(appData, 10, {
      ...DEFAULT_PREFERENCES,
      brightness: { low: 30, medium: 90, high: 180, max: 190 },
    })

    const config = new PreferencesConfigFile()
    await config.settled()

    expect(config.get().brightness).toEqual({ low: 30, medium: 90, high: 190, max: 190 })
    const file = path.join(appData, 'Photonics.rocks', 'prefs.json')
    const stored: unknown = JSON.parse(fs.readFileSync(file, 'utf-8'))
    expect(stored).toMatchObject({
      version: 14,
      data: { brightness: { low: 30, medium: 90, high: 190, max: 190 } },
    })
  })

  it('moves a stored v10 High brightness at the old default to 200 under a Max of 255', () => {
    const appData = freshAppData()
    seedPrefs(appData, 10, {
      ...DEFAULT_PREFERENCES,
      brightness: { low: 30, medium: 90, high: 180, max: 255 },
    })

    const prefs = new PreferencesConfigFile().get()

    expect(prefs.brightness).toEqual({ low: 30, medium: 90, high: 200, max: 255 })
  })

  it('keeps a High brightness a user sets back to 180 after a move capped at Max', async () => {
    const appData = freshAppData()
    seedPrefs(appData, 10, {
      ...DEFAULT_PREFERENCES,
      brightness: { low: 30, medium: 90, high: 180, max: 190 },
    })

    const first = new PreferencesConfigFile()
    await first.settled()
    expect(first.get().brightness?.high).toBe(190)
    await first.mutate((prefs) => ({ ...prefs, brightness: { ...prefs.brightness!, high: 180 } }))
    await first.settled()

    const second = new PreferencesConfigFile().get()
    const third = new PreferencesConfigFile().get()

    expect(second.brightness?.high).toBe(180)
    expect(third.brightness?.high).toBe(180)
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

  it('keeps the settings v0.7.0-alpha.7 requires through the upgrade of a stored v7 file', async () => {
    const appData = freshAppData()
    seedPrefs(appData, 7, {
      ...defaultsBeforeV14(),
      effectDebounce: 5,
      complex: false,
      cueConsistencyWindow: 4321,
    })

    const onCorruptRecovery = jest.fn()
    const config = new PreferencesConfigFile({ onCorruptRecovery })
    await config.settled()

    expect(config.get().cueConsistencyWindow).toBe(4321)
    expect(config.get().cueDomains.yarg.consistencyWindowMs).toBe(4321)
    expect(onCorruptRecovery).not.toHaveBeenCalled()
    const stored = storedPrefs(appData)
    expect(stored).toMatchObject({
      version: 14,
      data: { cueConsistencyWindow: 4321, effectDebounce: 5, complex: false },
    })
    expect(alpha7PrefsErrors(stored.data)).toEqual([])
  })

  it('puts the settings v0.7.0-alpha.7 requires back into a stored v11 file that lacks them', async () => {
    const appData = freshAppData()
    const current: Record<string, unknown> = { ...DEFAULT_PREFERENCES, clockRate: 13 }
    delete current.effectDebounce
    delete current.complex
    seedPrefs(appData, 11, current)

    const onCorruptRecovery = jest.fn()
    const config = new PreferencesConfigFile({ onCorruptRecovery })
    await config.settled()

    expect(onCorruptRecovery).not.toHaveBeenCalled()
    expect(config.get().clockRate).toBe(13)
    const stored = storedPrefs(appData)
    expect(stored).toMatchObject({
      version: 14,
      data: { clockRate: 13, effectDebounce: 0, complex: true },
    })
    expect(alpha7PrefsErrors(stored.data)).toEqual([])
  })

  it('gives a stored v11 file holding them as types v0.7.0-alpha.7 refuses their defaults', async () => {
    const appData = freshAppData()
    seedPrefs(appData, 11, { ...DEFAULT_PREFERENCES, effectDebounce: '5', complex: 1 })

    const config = new PreferencesConfigFile()
    await config.settled()

    const stored = storedPrefs(appData)
    expect(stored.data).toMatchObject({ effectDebounce: 0, complex: true })
    expect(alpha7PrefsErrors(stored.data)).toEqual([])
  })

  it('puts a missing effectDebounce back into a stored v12 file on load', async () => {
    const appData = freshAppData()
    const current: Record<string, unknown> = { ...DEFAULT_PREFERENCES, clockRate: 13 }
    delete current.effectDebounce
    seedPrefs(appData, 12, current)

    const onCorruptRecovery = jest.fn()
    const config = new PreferencesConfigFile({ onCorruptRecovery })
    await config.settled()

    expect(onCorruptRecovery).not.toHaveBeenCalled()
    const stored = storedPrefs(appData)
    expect(stored).toMatchObject({
      version: 14,
      data: { clockRate: 13, effectDebounce: 0, complex: true },
    })
    expect(alpha7PrefsErrors(stored.data)).toEqual([])
  })

  it('gives a stored v12 file holding complex as a string its default and keeps effectDebounce', async () => {
    const appData = freshAppData()
    seedPrefs(appData, 12, { ...DEFAULT_PREFERENCES, effectDebounce: 5, complex: 'yes' })

    const onCorruptRecovery = jest.fn()
    const config = new PreferencesConfigFile({ onCorruptRecovery })
    await config.settled()

    expect(onCorruptRecovery).not.toHaveBeenCalled()
    const stored = storedPrefs(appData)
    expect(stored).toMatchObject({ version: 14, data: { effectDebounce: 5, complex: true } })
    expect(alpha7PrefsErrors(stored.data)).toEqual([])
  })

  it('turns off Verse and Chorus in a stored v12 file and keeps the cues it lists', async () => {
    const appData = freshAppData()
    const all = createDefaultCueDomains()
    seedPrefs(appData, 12, {
      ...DEFAULT_PREFERENCES,
      cueDomains: {
        ...all,
        yarg: { ...all.yarg, disabledCues: { 'yarg-wash': ['Intro'], 'mine': ['Verse'] } },
        audio: { ...all.audio, disabledCues: { mine: ['Verse'] } },
      },
    })

    const onCorruptRecovery = jest.fn()
    const config = new PreferencesConfigFile({ onCorruptRecovery })
    await config.settled()

    expect(onCorruptRecovery).not.toHaveBeenCalled()
    const { yarg, audio } = config.get().cueDomains
    expect(yarg.disabledCues).toEqual({
      'yarg-fade': ['Verse', 'Chorus'],
      'yarg-sweeps': ['Verse', 'Chorus'],
      'yarg-symmetry': ['Verse', 'Chorus'],
      'yarg-wash': ['Intro', 'Verse', 'Chorus'],
      'mine': ['Verse'],
    })
    expect(audio.disabledCues).toEqual({ mine: ['Verse'] })
    expect(storedPrefs(appData)).toMatchObject({
      version: 14,
      data: { cueDomains: { yarg: { disabledCues: yarg.disabledCues } } },
    })
  })

  const verseBackOn: Array<[string, Record<string, string[]>]> = [
    [
      'with only Chorus listed for Fade Based',
      {
        'yarg-fade': ['Chorus'],
        'yarg-sweeps': ['Verse', 'Chorus'],
        'yarg-symmetry': ['Verse', 'Chorus'],
        'yarg-wash': ['Verse', 'Chorus'],
      },
    ],
    [
      'with no Fade Based entry',
      {
        'yarg-sweeps': ['Verse', 'Chorus'],
        'yarg-symmetry': ['Verse', 'Chorus'],
        'yarg-wash': ['Verse', 'Chorus'],
      },
    ],
  ]

  it.each(verseBackOn)(
    'keeps Verse on in Fade Based in a stored v13 file %s, launch after launch',
    (_, disabledCues) => {
      const appData = freshAppData()
      const all = createDefaultCueDomains()
      seedPrefs(appData, 13, {
        ...DEFAULT_PREFERENCES,
        cueDomains: { ...all, yarg: { ...all.yarg, disabledCues } },
      })

      const first = new PreferencesConfigFile().get()
      const second = new PreferencesConfigFile().get()

      expect(first.cueDomains.yarg.disabledCues).toEqual(disabledCues)
      expect(second.cueDomains.yarg.disabledCues).toEqual(disabledCues)
    },
  )

  it.each(verseBackOn)(
    'keeps Verse on in Fade Based in a stored v13 file %s when its YARG domain is repaired',
    async (_, disabledCues) => {
      const appData = freshAppData()
      const all = createDefaultCueDomains()
      seedPrefs(appData, 13, {
        ...DEFAULT_PREFERENCES,
        cueDomains: { ...all, yarg: { ...all.yarg, disabledCues, groupWeights: 'heavy' } },
      })

      const onCorruptRecovery = jest.fn()
      const config = new PreferencesConfigFile({ onCorruptRecovery })
      await config.settled()

      expect(onCorruptRecovery).not.toHaveBeenCalled()
      const { yarg } = config.get().cueDomains
      expect(yarg.groupWeights).toBeUndefined()
      expect(yarg.disabledCues).toEqual(disabledCues)
      const stored = storedPrefs(appData)
      expect(stored).toMatchObject({ data: { cueDomains: { yarg: { disabledCues } } } })
    },
  )

  /** Stored v13 cue domains: the RB3 lighting domain holds no switch timer, motion the one given. */
  function v13CueDomains(motionRange: Record<string, unknown>): Record<string, unknown> {
    const all = createDefaultCueDomains()
    const { cueDurationMin: _min, cueDurationMax: _max, ...rb3 } = all.rb3
    const { cueDurationMin: _mmin, cueDurationMax: _mmax, ...rb3Motion } = all.rb3Motion
    return { ...all, rb3, rb3Motion: { ...rb3Motion, ...motionRange } }
  }

  it('gives the RB3 lighting switch timer the motion range a stored v13 file holds', async () => {
    const appData = freshAppData()
    seedPrefs(appData, 13, {
      ...DEFAULT_PREFERENCES,
      cueDomains: v13CueDomains({ cueDurationMin: 30, cueDurationMax: 90 }),
    })

    const onCorruptRecovery = jest.fn()
    const config = new PreferencesConfigFile({ onCorruptRecovery })
    await config.settled()

    expect(onCorruptRecovery).not.toHaveBeenCalled()
    const { rb3, rb3Motion } = config.get().cueDomains
    expect(rb3).toMatchObject({ cueDurationMin: 30, cueDurationMax: 90 })
    expect(rb3Motion).toMatchObject({ cueDurationMin: 30, cueDurationMax: 90 })
    expect(storedPrefs(appData)).toMatchObject({
      version: 14,
      data: { prefsVersion: 14, cueDomains: { rb3: { cueDurationMin: 30, cueDurationMax: 90 } } },
    })
  })

  it('gives the RB3 lighting switch timer an inverted v13 motion range in order', () => {
    const appData = freshAppData()
    seedPrefs(appData, 13, {
      ...DEFAULT_PREFERENCES,
      cueDomains: v13CueDomains({ cueDurationMin: 90, cueDurationMax: 30 }),
    })

    const { rb3, rb3Motion } = new PreferencesConfigFile().get().cueDomains

    expect(rb3).toMatchObject({ cueDurationMin: 30, cueDurationMax: 90 })
    expect(rb3Motion).toMatchObject({ cueDurationMin: 30, cueDurationMax: 90 })
  })

  it.each<[string, Record<string, unknown>]>([
    ['no motion range', {}],
    ['a motion range with a bound outside 1-600 s', { cueDurationMin: 0, cueDurationMax: 90 }],
  ])(
    'loads the RB3 lighting switch timer of a stored v13 file with %s as 5 to 20 s',
    (_, range) => {
      const appData = freshAppData()
      seedPrefs(appData, 13, { ...DEFAULT_PREFERENCES, cueDomains: v13CueDomains(range) })

      const { rb3 } = new PreferencesConfigFile().get().cueDomains

      expect({ min: rb3.cueDurationMin ?? 5, max: rb3.cueDurationMax ?? 20 }).toEqual({
        min: 5,
        max: 20,
      })
    },
  )

  it('keeps the two RB3 switch timers apart once set, launch after launch', async () => {
    const appData = freshAppData()
    seedPrefs(appData, 13, {
      ...DEFAULT_PREFERENCES,
      cueDomains: v13CueDomains({ cueDurationMin: 30, cueDurationMax: 90 }),
    })
    const upgraded = new PreferencesConfigFile()
    await upgraded.settled()
    await upgraded.mutate((prefs) => ({
      ...prefs,
      cueDomains: {
        ...prefs.cueDomains,
        rb3: { ...prefs.cueDomains.rb3, cueDurationMin: 8, cueDurationMax: 12 },
      },
    }))

    const { rb3, rb3Motion } = new PreferencesConfigFile().get().cueDomains

    expect(rb3).toMatchObject({ cueDurationMin: 8, cueDurationMax: 12 })
    expect(rb3Motion).toMatchObject({ cueDurationMin: 30, cueDurationMax: 90 })
  })

  it('gives the YARG lighting domain alone the custom window a stored v13 file holds', async () => {
    const appData = freshAppData()
    seedPrefs(appData, 13, { ...defaultsBeforeV14(), cueConsistencyWindow: 12000 })

    const onCorruptRecovery = jest.fn()
    const config = new PreferencesConfigFile({ onCorruptRecovery })
    await config.settled()

    expect(onCorruptRecovery).not.toHaveBeenCalled()
    const { yarg, rb3, audio } = config.get().cueDomains
    expect(yarg.consistencyWindowMs).toBe(12000)
    expect(rb3.consistencyWindowMs).toBeUndefined()
    expect(audio.consistencyWindowMs).toBeUndefined()
    const stored = storedPrefs(appData)
    expect(stored).toMatchObject({
      version: 14,
      data: {
        prefsVersion: 14,
        cueConsistencyWindow: 12000,
        cueDomains: { yarg: { consistencyWindowMs: 12000 } },
      },
    })
    expect(stored.data).not.toHaveProperty('cueDomains.rb3.consistencyWindowMs')
    expect(alpha7PrefsErrors(stored.data)).toEqual([])
  })

  it.each<[string, unknown]>([
    ['no top-level window', undefined],
    ['a window above 300000 ms', 300001],
    ['a window that is a string', 'long'],
  ])('loads the YARG window of a stored v13 file with %s as the default', (_, window) => {
    const appData = freshAppData()
    const data: Record<string, unknown> = {
      ...DEFAULT_PREFERENCES,
      cueDomains: v13WindowlessDomains(),
      yargFallbackCueTimeMs: 61,
    }
    if (window === undefined) delete data.cueConsistencyWindow
    else data.cueConsistencyWindow = window
    seedPrefs(appData, 13, data)

    const onCorruptRecovery = jest.fn()
    const prefs = new PreferencesConfigFile({ onCorruptRecovery }).get()

    expect(onCorruptRecovery).not.toHaveBeenCalled()
    expect(prefs.yargFallbackCueTimeMs).toBe(61)
    expect(prefs.cueDomains.yarg.consistencyWindowMs ?? 2500).toBe(2500)
    expect(prefs.cueDomains.rb3.consistencyWindowMs).toBeUndefined()
  })

  it('keeps a window the YARG lighting domain of a stored v13 file already holds', () => {
    const appData = freshAppData()
    const domains = v13WindowlessDomains()
    seedPrefs(appData, 13, {
      ...DEFAULT_PREFERENCES,
      cueConsistencyWindow: 12000,
      cueDomains: { ...domains, yarg: { ...domains.yarg, consistencyWindowMs: 4000 } },
    })

    const { yarg, rb3 } = new PreferencesConfigFile().get().cueDomains

    expect(yarg.consistencyWindowMs).toBe(4000)
    expect(rb3.consistencyWindowMs).toBeUndefined()
  })

  it('keeps a YARG window set after the upgrade, launch after launch', async () => {
    const appData = freshAppData()
    seedPrefs(appData, 13, { ...defaultsBeforeV14(), cueConsistencyWindow: 12000 })
    const upgraded = new PreferencesConfigFile()
    await upgraded.settled()
    await upgraded.mutate((prefs) => ({
      ...prefs,
      cueDomains: {
        ...prefs.cueDomains,
        yarg: { ...prefs.cueDomains.yarg, consistencyWindowMs: 500 },
      },
    }))

    const { yarg, rb3 } = new PreferencesConfigFile().get().cueDomains

    expect(yarg.consistencyWindowMs).toBe(500)
    expect(rb3.consistencyWindowMs).toBeUndefined()
  })

  it.each<[string, Record<string, unknown>]>([
    ['out of range', { consistencyWindowMs: 1e9 }],
    ['not a number', { consistencyWindowMs: 'wide' }],
  ])('loads a v14 YARG window that is %s as the default and keeps the rest', (_, window) => {
    const appData = freshAppData()
    const all = createDefaultCueDomains()
    seedPrefs(appData, 14, {
      ...DEFAULT_PREFERENCES,
      clockRate: 13,
      cueDomains: { ...all, yarg: { ...all.yarg, enabledGroups: ['yarg-wash'], ...window } },
    })

    const onCorruptRecovery = jest.fn()
    const prefs = new PreferencesConfigFile({ onCorruptRecovery }).get()

    expect(onCorruptRecovery).not.toHaveBeenCalled()
    expect(prefs.clockRate).toBe(13)
    expect(prefs.cueDomains.yarg).toMatchObject({
      consistencyWindowMs: 2500,
      enabledGroups: ['yarg-wash'],
    })
  })

  it.each([13, 14])(
    'keeps YARG and audio motion holds that differ in a stored v%i file',
    async (version) => {
      const appData = freshAppData()
      const all = createDefaultCueDomains()
      seedPrefs(appData, version, {
        ...(version < 14 ? defaultsBeforeV14() : DEFAULT_PREFERENCES),
        cueDomains: {
          ...(version < 14 ? v13WindowlessDomains() : all),
          yargMotion: { ...all.yargMotion, minimumHoldMs: 1200 },
          audioMotion: { ...all.audioMotion, minimumHoldMs: 9900 },
        },
      })

      const onCorruptRecovery = jest.fn()
      const config = new PreferencesConfigFile({ onCorruptRecovery })
      await config.settled()

      expect(onCorruptRecovery).not.toHaveBeenCalled()
      const { yargMotion, audioMotion } = config.get().cueDomains
      expect(yargMotion.minimumHoldMs).toBe(1200)
      expect(audioMotion.minimumHoldMs).toBe(9900)
      expect(storedPrefs(appData)).toMatchObject({
        data: {
          cueDomains: { yargMotion: { minimumHoldMs: 1200 }, audioMotion: { minimumHoldMs: 9900 } },
        },
      })
    },
  )

  it('writes a file v0.7.0-alpha.7 loads on a fresh install and on each save', async () => {
    const appData = freshAppData()

    const config = new PreferencesConfigFile()
    await config.settled()
    const fresh = storedPrefs(appData)
    await config.mutate((prefs) => ({ ...prefs, clockRate: 14 }))
    const saved = storedPrefs(appData)

    expect(alpha7PrefsErrors(fresh.data)).toEqual([])
    expect(saved.data).toMatchObject({ clockRate: 14 })
    expect(alpha7PrefsErrors(saved.data)).toEqual([])
  })

  it('keeps the choices made here through a save by v0.7.0-alpha.7 and back', async () => {
    const appData = freshAppData()
    const release = JSON.parse(fs.readFileSync(path.join(ALPHA7_USER, 'prefs.json'), 'utf-8'))
    seedPrefs(appData, release.version, release.data)
    const upgraded = new PreferencesConfigFile()
    await upgraded.settled()
    await upgraded.mutate((prefs) => ({
      ...prefs,
      ...USER_CHOICES,
      brightness: { ...prefs.brightness!, high: 180 },
      cueDomains: {
        ...prefs.cueDomains,
        yarg: { ...prefs.cueDomains.yarg, consistencyWindowMs: 7000 },
      },
    }))
    const here = storedPrefs(appData)
    expect(alpha7PrefsErrors(here.data)).toEqual([])
    const back = alpha7SavedPrefs(here.data, { clockRate: 12 })
    seedPrefs(appData, back.version, back.data)

    const onCorruptRecovery = jest.fn()
    const returned = new PreferencesConfigFile({ onCorruptRecovery })
    await returned.settled()

    expect(onCorruptRecovery).not.toHaveBeenCalled()
    expect(returned.get()).toMatchObject({
      ...USER_CHOICES,
      clockRate: 12,
      brightness: { high: 180 },
      cueDomains: { yarg: { consistencyWindowMs: 7000 } },
    })
  })

  it.each<[string, number, unknown, Record<string, unknown>]>([
    ['no version in its data, stored at 6', 6, undefined, choicesAfter(6)],
    ['no version in its data, stored at 7', 7, undefined, choicesAfter(7)],
    ['no version in its data, stored at 8', 8, undefined, choicesAfter(8)],
    ['no version in its data, stored at 9', 9, undefined, choicesAfter(9)],
    ['no version in its data, stored at 10', 10, undefined, choicesAfter(10)],
    ['no version in its data, stored at 11', 11, undefined, choicesAfter(11)],
    ['no version in its data, stored at 12', 12, undefined, choicesAfter(12)],
    ['no version in its data, stored at 13', 13, undefined, choicesAfter(13)],
    ["this build's version in its data under a file at 6", 6, 14, choicesAfter(14)],
    ["a data version above the file's", 6, 9, choicesAfter(9)],
    ["a data version below the file's", 9, 6, choicesAfter(9)],
    ['a data version as a string', 6, '14', choicesAfter(6)],
    ['a data version that is not a whole number', 6, 11.5, choicesAfter(6)],
    ['a negative data version', 6, -1, choicesAfter(6)],
    ['a null data version', 6, null, choicesAfter(6)],
  ])('migrates a file with %s from the higher whole version', async (_, version, inData, after) => {
    const appData = freshAppData()
    seedPrefs(appData, version, {
      ...defaultsBeforeV14(),
      ...USER_CHOICES,
      brightness: { ...DEFAULT_PREFERENCES.brightness!, high: 180 },
      ...(inData === undefined ? {} : { prefsVersion: inData }),
    })

    const onCorruptRecovery = jest.fn()
    const config = new PreferencesConfigFile({ onCorruptRecovery })
    await config.settled()
    await config.mutate((prefs) => ({ ...prefs, clockRate: 14 }))

    expect(onCorruptRecovery).not.toHaveBeenCalled()
    const prefs = config.get()
    expect({
      rb3Mode: prefs.rb3Prefs?.processingMode,
      window: consistencyWindowOf(prefs.cueDomains.yarg),
      lifetime: prefs.yargCueMaxLifetimeMs,
      high: prefs.brightness?.high,
    }).toEqual(after)
    expect(storedPrefs(appData)).toMatchObject({ version: 14, data: { prefsVersion: 14 } })
  })

  it("holds a file whose data carries a version above this build's as a newer build's", async () => {
    const appData = freshAppData()
    seedPrefs(appData, 6, { ...DEFAULT_PREFERENCES, ...USER_CHOICES, prefsVersion: 15 })
    const before = fs.readFileSync(path.join(appData, 'Photonics.rocks', 'prefs.json'), 'utf-8')

    const onCorruptRecovery = jest.fn()
    const config = new PreferencesConfigFile({ onCorruptRecovery })
    await config.settled()

    expect(onCorruptRecovery).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'newerVersion' }),
    )
    expect(config.get()).toMatchObject(USER_CHOICES)
    await expect(config.mutate((prefs) => ({ ...prefs, clockRate: 14 }))).rejects.toThrow()
    const after = fs.readFileSync(path.join(appData, 'Photonics.rocks', 'prefs.json'), 'utf-8')
    expect(after).toBe(before)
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
