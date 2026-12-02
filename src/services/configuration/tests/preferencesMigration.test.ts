import { DEFAULT_PREFERENCES } from '../configurationDefaults'
import { applyLegacySenderFlatToNested } from '../legacySenderFlatKeys'
import {
  migratePrefsV3ToV4,
  migratePrefsV4ToV5,
  migratePrefsV5ToV6,
  migratePrefsV6ToV7,
  migratePrefsV8ToV9,
  migratePrefsV9ToV10,
  migratePrefsV10ToV11,
  migratePrefsV11ToV12,
  migratePrefsV12ToV13,
  migratePrefsV13ToV14,
} from '../preferencesMigration'
import {
  healStoredAudioGameMode,
  healStoredClockRate,
  healStoredSenderConfigs,
  repairCueDomains,
} from '../preferencesLoadRepair'
import type { AppPreferences } from '../configurationDefaults'
import { validateSenderEnablePayload } from '../../../main/ipc/validation/senderValidation'
import {
  CUE_DOMAINS,
  consistencyWindowOf,
  createDefaultCueDomainPrefs,
  createDefaultCueDomains,
} from '../cueDomainTypes'
import { CUE_CONSISTENCY_WINDOW_MS_DEFAULT } from '../../../shared/cueConsistencyWindow'

describe('migratePrefsV3ToV4', () => {
  it('maps flat v3 keys into cueDomains and drops legacy top-level fields', () => {
    const flat = {
      yargFallbackCueTimeMs: 10,
      enabledCueGroups: ['a', 'b'],
      knownYargCueGroups: ['a', 'b'],
      enabledAudioCueGroups: ['c'],
      knownAudioCueGroups: ['c'],
      disabledYargCues: { a: ['x'] },
      disabledAudioCues: { c: ['t'] },
      enabledMotionCueGroups: ['m1'],
      knownMotionCueGroups: ['m1'],
      disabledMotionCues: { m1: ['q'] },
      enabledAudioMotionCueGroups: ['am1'],
      knownAudioMotionCueGroups: ['am1'],
      disabledAudioMotionCues: { am1: ['r'] },
      motionGroupSelectionMode: 'oncePerSong' as const,
      audioMotionGroupSelectionMode: 'none' as const,
      motionCueMinimumHoldMs: 3000,
      motionCueProbabilityPercent: 50,
      audioMotionCueProbabilityPercent: 60,
      activeYargMotionCueRef: { groupId: 'g1', cueId: 'c1' },
      activeAudioMotionCueRef: null,
      cueGroupSelectionMode: 'oncePerSong' as const,
    }
    const out = migratePrefsV3ToV4(flat, DEFAULT_PREFERENCES)
    expect(out.yargFallbackCueTimeMs).toBe(10)
    expect('enabledCueGroups' in out).toBe(false)
    expect(out.cueDomains.yarg.enabledGroups).toEqual(['a', 'b'])
    expect(out.cueDomains.yarg.selectionMode).toBe('oncePerSong')
    expect(out.cueDomains.audio.enabledGroups).toEqual(['c'])
    expect(out.cueDomains.yargMotion.selectionMode).toBe('oncePerSong')
    expect(out.cueDomains.yargMotion.minimumHoldMs).toBe(3000)
    expect(out.cueDomains.audioMotion.minimumHoldMs).toBe(3000)
    expect(out.cueDomains.yargMotion.probabilityPercent).toBe(50)
    expect(out.cueDomains.audioMotion.probabilityPercent).toBe(60)
    expect(out.cueDomains.yargMotion.activeCueRef).toEqual({ groupId: 'g1', cueId: 'c1' })
    expect(out.cueDomains.audioMotion.activeCueRef).toBeNull()
  })

  it('moves enttecProPort into enttecProConfig and omits the flat key', () => {
    const flat = {
      enttecProPort: 'COM3',
    }
    const out = migratePrefsV3ToV4(flat, DEFAULT_PREFERENCES)
    expect('enttecProPort' in out).toBe(false)
    expect(out.enttecProConfig).toBeDefined()
    expect(out.enttecProConfig!.port).toBe('COM3')
  })

  it('moves openDmxPort and openDmxSpeed into openDmxConfig and omits flat keys', () => {
    const flat = {
      openDmxPort: '/dev/cu.usb',
      openDmxSpeed: 30,
    }
    const out = migratePrefsV3ToV4(flat, DEFAULT_PREFERENCES)
    expect('openDmxPort' in out).toBe(false)
    expect('openDmxSpeed' in out).toBe(false)
    expect(out.openDmxConfig).toBeDefined()
    expect(out.openDmxConfig!.port).toBe('/dev/cu.usb')
    expect(out.openDmxConfig!.dmxSpeed).toBe(30)
  })

  it('is idempotent when the input is already a merged v4 object', () => {
    const flatV3 = {
      yargFallbackCueTimeMs: 1,
      enabledCueGroups: ['a'],
    }
    const once = migratePrefsV3ToV4(flatV3, DEFAULT_PREFERENCES)
    const again = migratePrefsV3ToV4(once, DEFAULT_PREFERENCES)
    expect(again).toEqual(once)
  })

  it('keeps a nested disabled-cue map whole, with no default laid under it', () => {
    const out = migratePrefsV3ToV4(
      { cueDomains: { yarg: { disabledCues: { mine: ['Verse'] } } } },
      DEFAULT_PREFERENCES,
    )
    expect(out.cueDomains.yarg.disabledCues).toEqual({ mine: ['Verse'] })
  })
})

describe('migratePrefsV4ToV5', () => {
  it('applies the new defaults to the four changed settings', () => {
    const v4 = {
      ...DEFAULT_PREFERENCES,
      cueConsistencyWindow: 60000,
      stageKitPrefs: { yargPriority: 'prefer-for-tracked' as const },
      cueDomains: {
        ...createDefaultCueDomains(),
        yargMotion: { ...createDefaultCueDomains().yargMotion, probabilityPercent: 100 },
        audioMotion: { ...createDefaultCueDomains().audioMotion, probabilityPercent: 100 },
      },
    }
    const out = migratePrefsV4ToV5(v4, DEFAULT_PREFERENCES)
    expect(out.cueConsistencyWindow).toBe(2500)
    expect(out.stageKitPrefs!.yargPriority).toBe('random')
    expect(out.cueDomains.yargMotion.probabilityPercent).toBe(50)
    expect(out.cueDomains.audioMotion.probabilityPercent).toBe(50)
  })

  it('overwrites previously customized values for the changed settings', () => {
    const v4 = {
      ...DEFAULT_PREFERENCES,
      cueConsistencyWindow: 25000,
      stageKitPrefs: { yargPriority: 'never' as const },
      cueDomains: {
        ...createDefaultCueDomains(),
        yargMotion: { ...createDefaultCueDomains().yargMotion, probabilityPercent: 80 },
        audioMotion: { ...createDefaultCueDomains().audioMotion, probabilityPercent: 30 },
      },
    }
    const out = migratePrefsV4ToV5(v4, DEFAULT_PREFERENCES)
    expect(out.cueConsistencyWindow).toBe(2500)
    expect(out.stageKitPrefs!.yargPriority).toBe('random')
    expect(out.cueDomains.yargMotion.probabilityPercent).toBe(50)
    expect(out.cueDomains.audioMotion.probabilityPercent).toBe(50)
  })

  it('preserves unrelated preferences and selection modes', () => {
    const v4 = {
      ...DEFAULT_PREFERENCES,
      yargFallbackCueTimeMs: 42,
      cueDomains: {
        ...createDefaultCueDomains(),
        yarg: {
          ...createDefaultCueDomains().yarg,
          enabledGroups: ['stagekit', 'custom'],
          selectionMode: 'oncePerSong' as const,
        },
        yargMotion: {
          ...createDefaultCueDomains().yargMotion,
          selectionMode: 'none' as const,
          minimumHoldMs: 8000,
        },
      },
    }
    const out = migratePrefsV4ToV5(v4, DEFAULT_PREFERENCES)
    expect(out.yargFallbackCueTimeMs).toBe(42)
    expect(out.cueDomains.yarg.enabledGroups).toEqual(['stagekit', 'custom'])
    expect(out.cueDomains.yarg.selectionMode).toBe('oncePerSong')
    expect(out.cueDomains.yargMotion.selectionMode).toBe('none')
    expect(out.cueDomains.yargMotion.minimumHoldMs).toBe(8000)
  })

  it('falls back to defaults when cueDomains or stageKitPrefs are missing', () => {
    const partial = { yargFallbackCueTimeMs: 7 } as unknown
    const out = migratePrefsV4ToV5(partial, DEFAULT_PREFERENCES)
    expect(out.cueConsistencyWindow).toBe(2500)
    expect(out.stageKitPrefs!.yargPriority).toBe('random')
    expect(out.cueDomains.yargMotion.probabilityPercent).toBe(50)
    expect(out.cueDomains.audioMotion.probabilityPercent).toBe(50)
  })

  it('is idempotent once already at v5 defaults', () => {
    const once = migratePrefsV4ToV5(DEFAULT_PREFERENCES, DEFAULT_PREFERENCES)
    const again = migratePrefsV4ToV5(once, DEFAULT_PREFERENCES)
    expect(again).toEqual(once)
  })

  it('does not throw on cueDomains that predate the rb3 domains', () => {
    const all = createDefaultCueDomains()
    const v4 = {
      ...DEFAULT_PREFERENCES,
      cueDomains: {
        yarg: all.yarg,
        audio: all.audio,
        yargMotion: all.yargMotion,
        audioMotion: all.audioMotion,
      },
    } as unknown
    const out = migratePrefsV4ToV5(v4, DEFAULT_PREFERENCES)
    for (const d of CUE_DOMAINS) {
      expect(out.cueDomains[d]).toBeDefined()
    }
  })
})

describe('migratePrefsV5ToV6', () => {
  const fourOldDomains = () => {
    const all = createDefaultCueDomains()
    return {
      yarg: all.yarg,
      audio: all.audio,
      yargMotion: all.yargMotion,
      audioMotion: all.audioMotion,
    }
  }

  it('seeds rb3 and rb3Motion for a v5 file that predates them, preserving everything else', () => {
    const all = createDefaultCueDomains()
    const v5 = {
      ...DEFAULT_PREFERENCES,
      yargFallbackCueTimeMs: 33,
      cueDomains: {
        ...fourOldDomains(),
        yarg: { ...all.yarg, enabledGroups: ['stagekit', 'custom'] },
      },
    } as unknown
    const out = migratePrefsV5ToV6(v5, DEFAULT_PREFERENCES)
    expect(out.cueDomains.rb3).toEqual(createDefaultCueDomainPrefs('rb3'))
    expect(out.cueDomains.rb3Motion).toEqual(createDefaultCueDomainPrefs('rb3Motion'))
    expect(out.cueDomains.yarg.enabledGroups).toEqual(['stagekit', 'custom'])
    expect(out.yargFallbackCueTimeMs).toBe(33)
  })

  it('backfills the switch-timer range on an RB3 lighting domain that predates it', () => {
    const all = createDefaultCueDomains()
    const { cueDurationMin: _min, cueDurationMax: _max, ...rb3 } = all.rb3
    const v5 = { ...DEFAULT_PREFERENCES, cueDomains: { ...all, rb3 } }
    const out = migratePrefsV5ToV6(v5, DEFAULT_PREFERENCES)
    expect(out.cueDomains.rb3).toMatchObject({ cueDurationMin: 5, cueDurationMax: 20 })
  })

  it('leaves an already-populated rb3 domain untouched', () => {
    const all = createDefaultCueDomains()
    const v5 = {
      ...DEFAULT_PREFERENCES,
      cueDomains: {
        ...all,
        rb3: { ...all.rb3, enabledGroups: ['stagekit'], disabledCues: { g: ['c'] } },
      },
    }
    const out = migratePrefsV5ToV6(v5, DEFAULT_PREFERENCES)
    expect(out.cueDomains.rb3.enabledGroups).toEqual(['stagekit'])
    expect(out.cueDomains.rb3.disabledCues).toEqual({ g: ['c'] })
  })

  it('falls back to default domains when cueDomains is missing', () => {
    const out = migratePrefsV5ToV6({ yargFallbackCueTimeMs: 5 } as unknown, DEFAULT_PREFERENCES)
    for (const d of CUE_DOMAINS) {
      expect(out.cueDomains[d]).toBeDefined()
    }
    expect(out.cueDomains.rb3).toEqual(createDefaultCueDomainPrefs('rb3'))
  })

  it('is idempotent once already at v6', () => {
    const once = migratePrefsV5ToV6(DEFAULT_PREFERENCES, DEFAULT_PREFERENCES)
    const again = migratePrefsV5ToV6(once, DEFAULT_PREFERENCES)
    expect(again).toEqual(once)
  })
})

describe('migratePrefsV6ToV7', () => {
  it('moves a direct-mode install onto cue mode, preserving everything else', () => {
    const v6 = {
      ...DEFAULT_PREFERENCES,
      yargFallbackCueTimeMs: 44,
      rb3Prefs: { processingMode: 'direct' as const },
    }
    const out = migratePrefsV6ToV7(v6)
    expect(out.rb3Prefs).toEqual({ processingMode: 'cue' })
    expect(out.yargFallbackCueTimeMs).toBe(44)
    expect(out.cueDomains).toEqual(v6.cueDomains)
  })

  it('sets cue mode on a file with no RB3 preferences', () => {
    const { rb3Prefs: _omitted, ...v6 } = DEFAULT_PREFERENCES
    const out = migratePrefsV6ToV7(v6)
    expect(out.rb3Prefs).toEqual({ processingMode: 'cue' })
  })
})

describe('migratePrefsV8ToV9', () => {
  it('moves a window at the old 10000 ms default onto the current default', () => {
    const out = migratePrefsV8ToV9({
      ...DEFAULT_PREFERENCES,
      cueConsistencyWindow: 10000,
      yargFallbackCueTimeMs: 45,
    })
    expect(out.cueConsistencyWindow).toBe(2500)
    expect(out.yargFallbackCueTimeMs).toBe(45)
  })

  it.each([0, 1500, 9999, 30000])('keeps a window of %i ms', (cueConsistencyWindow) => {
    const out = migratePrefsV8ToV9({ ...DEFAULT_PREFERENCES, cueConsistencyWindow })
    expect(out.cueConsistencyWindow).toBe(cueConsistencyWindow)
  })
})

describe('migratePrefsV9ToV10', () => {
  it('moves a lifetime at the old 0 ms off value onto the current default', () => {
    const out = migratePrefsV9ToV10({
      ...DEFAULT_PREFERENCES,
      yargCueMaxLifetimeMs: 0,
      yargFallbackCueTimeMs: 45,
    })
    expect(out.yargCueMaxLifetimeMs).toBe(15000)
    expect(out.yargFallbackCueTimeMs).toBe(45)
  })

  it.each([1000, 15000, 30000, 600000])('keeps a lifetime of %i ms', (yargCueMaxLifetimeMs) => {
    const out = migratePrefsV9ToV10({ ...DEFAULT_PREFERENCES, yargCueMaxLifetimeMs })
    expect(out.yargCueMaxLifetimeMs).toBe(yargCueMaxLifetimeMs)
  })
})

describe('migratePrefsV10ToV11', () => {
  it('moves a High brightness at the old 180 default onto the current one', () => {
    const out = migratePrefsV10ToV11({
      ...DEFAULT_PREFERENCES,
      brightness: { low: 30, medium: 90, high: 180, max: 240 },
      yargFallbackCueTimeMs: 45,
    })
    expect(out.brightness).toEqual({ low: 30, medium: 90, high: 200, max: 240 })
    expect(out.yargFallbackCueTimeMs).toBe(45)
  })

  it.each([
    [190, 190],
    [0, 0],
    [200, 200],
    [255, 200],
  ])('moves a High brightness at 180 under a Max of %i onto %i', (max, high) => {
    const out = migratePrefsV10ToV11({
      ...DEFAULT_PREFERENCES,
      brightness: { low: 30, medium: 90, high: 180, max },
    })
    expect(out.brightness).toEqual({ low: 30, medium: 90, high, max })
  })

  it.each([undefined, null, '190'])(
    'moves a High brightness at 180 onto the current default when Max is %p',
    (max) => {
      const out = migratePrefsV10ToV11({
        ...DEFAULT_PREFERENCES,
        brightness: { low: 30, medium: 90, high: 180, max },
      } as unknown as AppPreferences)
      expect(out.brightness?.high).toBe(200)
    },
  )

  it.each([0, 150, 200, 255])('keeps a High brightness of %i', (high) => {
    const out = migratePrefsV10ToV11({
      ...DEFAULT_PREFERENCES,
      brightness: { ...DEFAULT_PREFERENCES.brightness!, high },
    })
    expect(out.brightness?.high).toBe(high)
  })

  it('returns prefs with no brightness as they are', () => {
    const prefs = { ...DEFAULT_PREFERENCES, brightness: undefined }
    expect(migratePrefsV10ToV11(prefs)).toBe(prefs)
  })

  it('returns prefs whose brightness is not an object as they are', () => {
    const prefs = { ...DEFAULT_PREFERENCES, brightness: 180 } as unknown as AppPreferences
    expect(migratePrefsV10ToV11(prefs)).toBe(prefs)
  })
})

describe('migratePrefsV11ToV12', () => {
  it('gives prefs without the two settings v0.7.0-alpha.7 requires their defaults', () => {
    const { effectDebounce: _effectDebounce, complex: _complex, ...prefs } = DEFAULT_PREFERENCES
    const out = migratePrefsV11ToV12({ ...prefs, clockRate: 13 })
    expect(out).toMatchObject({ effectDebounce: 0, complex: true, clockRate: 13 })
  })

  it('keeps the values a stored file holds for them', () => {
    const out = migratePrefsV11ToV12({
      ...DEFAULT_PREFERENCES,
      effectDebounce: 100,
      complex: false,
    })
    expect(out).toMatchObject({ effectDebounce: 100, complex: false })
  })
})

describe('migratePrefsV12ToV13', () => {
  const SHIPPED_OFF = {
    'yarg-fade': ['Verse', 'Chorus'],
    'yarg-sweeps': ['Verse', 'Chorus'],
    'yarg-symmetry': ['Verse', 'Chorus'],
    'yarg-wash': ['Verse', 'Chorus'],
  }

  /** Stored data in any shape, as the load hands it to a migration. */
  function stored(value: unknown): AppPreferences {
    return JSON.parse(JSON.stringify(value))
  }

  function withYargDisabled(disabledCues: Record<string, string[]>): AppPreferences {
    const domains = createDefaultCueDomains()
    return {
      ...DEFAULT_PREFERENCES,
      cueDomains: { ...domains, yarg: { ...domains.yarg, disabledCues } },
    }
  }

  it('turns off Verse and Chorus in the four libraries when nothing is off', () => {
    const out = migratePrefsV12ToV13(withYargDisabled({}))
    expect(out.cueDomains.yarg.disabledCues).toEqual(SHIPPED_OFF)
  })

  it('keeps the cues a group already lists and every other group', () => {
    const out = migratePrefsV12ToV13(
      withYargDisabled({ 'yarg-wash': ['Intro', 'Solo'], 'mine': ['Verse'] }),
    )
    expect(out.cueDomains.yarg.disabledCues).toEqual({
      ...SHIPPED_OFF,
      'yarg-wash': ['Intro', 'Solo', 'Verse', 'Chorus'],
      'mine': ['Verse'],
    })
  })

  it('adds nothing twice to a group that already lists Verse', () => {
    const out = migratePrefsV12ToV13(withYargDisabled({ 'yarg-fade': ['Verse'] }))
    expect(out.cueDomains.yarg.disabledCues['yarg-fade']).toEqual(['Verse', 'Chorus'])
  })

  it('leaves a map that already lists both as it was', () => {
    const out = migratePrefsV12ToV13(withYargDisabled(SHIPPED_OFF))
    expect(out.cueDomains.yarg.disabledCues).toEqual(SHIPPED_OFF)
  })

  it('creates the list for a group whose stored value is not one', () => {
    const prefs = stored(withYargDisabled({}))
    const disabledCues: Record<string, unknown> = prefs.cueDomains.yarg.disabledCues
    disabledCues['yarg-fade'] = 'Verse'
    const out = migratePrefsV12ToV13(prefs)
    expect(out.cueDomains.yarg.disabledCues['yarg-fade']).toEqual(['Verse', 'Chorus'])
  })

  it('does not change the stored map it reads', () => {
    const prefs = withYargDisabled({ 'yarg-fade': ['Intro'] })
    migratePrefsV12ToV13(prefs)
    expect(prefs.cueDomains.yarg.disabledCues).toEqual({ 'yarg-fade': ['Intro'] })
  })

  it('leaves every other domain and setting as stored', () => {
    const input = { ...withYargDisabled({}), clockRate: 13 }
    const out = migratePrefsV12ToV13(input)
    expect(out.clockRate).toBe(13)
    for (const d of CUE_DOMAINS.filter((domain) => domain !== 'yarg')) {
      expect(out.cueDomains[d]).toBe(input.cueDomains[d])
    }
  })

  const yargDomain = createDefaultCueDomainPrefs('yarg')
  it.each<[string, unknown]>([
    ['prefs that are null', null],
    ['prefs that are a list', []],
    ['cue domains that are a string', { ...DEFAULT_PREFERENCES, cueDomains: 'all' }],
    ['cue domains that are a list', { ...DEFAULT_PREFERENCES, cueDomains: [] }],
    ['no YARG domain', { ...DEFAULT_PREFERENCES, cueDomains: { audio: yargDomain } }],
    ['a YARG domain that is null', { ...DEFAULT_PREFERENCES, cueDomains: { yarg: null } }],
    [
      'a YARG domain with no disabled-cue map',
      { ...DEFAULT_PREFERENCES, cueDomains: { yarg: { enabledGroups: [], knownGroups: [] } } },
    ],
    [
      'a disabled-cue map that is a list',
      { ...DEFAULT_PREFERENCES, cueDomains: { yarg: { ...yargDomain, disabledCues: [] } } },
    ],
    [
      'a disabled-cue map that is a string',
      { ...DEFAULT_PREFERENCES, cueDomains: { yarg: { ...yargDomain, disabledCues: 'Verse' } } },
    ],
  ])('returns %s as they are', (_, value) => {
    const prefs = stored(value)
    expect(migratePrefsV12ToV13(prefs)).toBe(prefs)
  })
})

describe('migratePrefsV13ToV14', () => {
  /**
   * Stored v13 data: the RB3 lighting domain holds no range, the motion domain the one given. The
   * YARG lighting domain already carries a consistency window, so only the switch timer copy acts.
   */
  function v13(motionRange: Record<string, unknown>): AppPreferences {
    const domains = createDefaultCueDomains()
    const { cueDurationMin: _min, cueDurationMax: _max, ...rb3 } = domains.rb3
    const { cueDurationMin: _mmin, cueDurationMax: _mmax, ...rb3Motion } = domains.rb3Motion
    return JSON.parse(
      JSON.stringify({
        ...DEFAULT_PREFERENCES,
        cueDomains: { ...domains, rb3, rb3Motion: { ...rb3Motion, ...motionRange } },
      }),
    )
  }

  it('copies the stored RB3 motion range into the RB3 lighting domain', () => {
    const out = migratePrefsV13ToV14(v13({ cueDurationMin: 30, cueDurationMax: 90 }))
    expect(out.cueDomains.rb3).toMatchObject({ cueDurationMin: 30, cueDurationMax: 90 })
    expect(out.cueDomains.rb3Motion).toMatchObject({ cueDurationMin: 30, cueDurationMax: 90 })
  })

  it('puts an inverted motion range in order as it copies it', () => {
    const out = migratePrefsV13ToV14(v13({ cueDurationMin: 90, cueDurationMax: 30 }))
    expect(out.cueDomains.rb3).toMatchObject({ cueDurationMin: 30, cueDurationMax: 90 })
  })

  it('copies a motion range at the ends of 1-600 s', () => {
    const out = migratePrefsV13ToV14(v13({ cueDurationMin: 1, cueDurationMax: 600 }))
    expect(out.cueDomains.rb3).toMatchObject({ cueDurationMin: 1, cueDurationMax: 600 })
  })

  it('keeps every other lighting setting and every other domain as stored', () => {
    const prefs = v13({ cueDurationMin: 30, cueDurationMax: 90 })
    prefs.cueDomains.rb3.enabledGroups = ['rb3-glow']
    prefs.cueDomains.rb3.selectionMode = 'oncePerSong'
    const out = migratePrefsV13ToV14({ ...prefs, clockRate: 13 })
    expect(out.clockRate).toBe(13)
    expect(out.cueDomains.rb3).toEqual({
      ...prefs.cueDomains.rb3,
      cueDurationMin: 30,
      cueDurationMax: 90,
    })
    for (const d of CUE_DOMAINS.filter((domain) => domain !== 'rb3')) {
      expect(out.cueDomains[d]).toBe(prefs.cueDomains[d])
    }
  })

  it('does not change the stored lighting domain it reads', () => {
    const prefs = v13({ cueDurationMin: 30, cueDurationMax: 90 })
    migratePrefsV13ToV14(prefs)
    expect(prefs.cueDomains.rb3.cueDurationMin).toBeUndefined()
  })

  it.each<[string, Record<string, unknown>]>([
    ['no range', {}],
    ['only a minimum', { cueDurationMin: 30 }],
    ['only a maximum', { cueDurationMax: 90 }],
    ['a minimum below 1 s', { cueDurationMin: 0, cueDurationMax: 90 }],
    ['a maximum above 600 s', { cueDurationMin: 30, cueDurationMax: 601 }],
    ['a bound that is a string', { cueDurationMin: '30', cueDurationMax: 90 }],
    ['a bound that is null', { cueDurationMin: 30, cueDurationMax: null }],
  ])('leaves the lighting domain for the defaults under a motion range with %s', (_, range) => {
    const prefs = v13(range)
    expect(migratePrefsV13ToV14(prefs)).toBe(prefs)
  })

  it.each<[string, Record<string, unknown>]>([
    ['both bounds', { cueDurationMin: 8, cueDurationMax: 12 }],
    ['only a minimum', { cueDurationMin: 8 }],
    ['only a maximum', { cueDurationMax: 12 }],
    ['a bound the load repair resets', { cueDurationMin: 0 }],
  ])('keeps a lighting domain that already stores %s', (_, lightingRange) => {
    const prefs = v13({ cueDurationMin: 30, cueDurationMax: 90 })
    Object.assign(prefs.cueDomains.rb3, lightingRange)
    expect(migratePrefsV13ToV14(prefs)).toBe(prefs)
  })

  const rb3Domain = createDefaultCueDomainPrefs('rb3')
  it.each<[string, unknown]>([
    ['prefs that are null', null],
    ['prefs that are a list', []],
    ['cue domains that are a string', { ...DEFAULT_PREFERENCES, cueDomains: 'all' }],
    ['no RB3 lighting domain', { ...DEFAULT_PREFERENCES, cueDomains: { rb3Motion: rb3Domain } }],
    ['an RB3 lighting domain that is a list', { ...DEFAULT_PREFERENCES, cueDomains: { rb3: [] } }],
    [
      'no RB3 motion domain',
      { ...DEFAULT_PREFERENCES, cueDomains: { rb3: { enabledGroups: [], knownGroups: [] } } },
    ],
    [
      'an RB3 motion domain that is null',
      { ...DEFAULT_PREFERENCES, cueDomains: { rb3: { enabledGroups: [] }, rb3Motion: null } },
    ],
  ])('returns %s as they are', (_, value) => {
    const prefs = JSON.parse(JSON.stringify(value)) as AppPreferences
    expect(migratePrefsV13ToV14(prefs)).toBe(prefs)
  })
})

describe('migratePrefsV13ToV14 consistency window', () => {
  /**
   * Stored v13 data: the top-level window given, where `undefined` stores none, and no window on
   * any domain.
   */
  function v13(window: unknown): AppPreferences {
    const domains = createDefaultCueDomains()
    const { consistencyWindowMs: _y, ...yarg } = domains.yarg
    const prefs: Record<string, unknown> = JSON.parse(
      JSON.stringify({ ...DEFAULT_PREFERENCES, cueDomains: { ...domains, yarg } }),
    )
    if (window === undefined) delete prefs.cueConsistencyWindow
    else prefs.cueConsistencyWindow = window
    return prefs as unknown as AppPreferences
  }

  it('gives the YARG lighting domain a custom top-level window', () => {
    const out = migratePrefsV13ToV14(v13(12000))

    expect(out.cueDomains.yarg.consistencyWindowMs).toBe(12000)
  })

  it('leaves the RB3 lighting domain without a window', () => {
    const prefs = v13(12000)

    const out = migratePrefsV13ToV14(prefs)

    expect(out.cueDomains.rb3).toBe(prefs.cueDomains.rb3)
    expect(out.cueDomains.rb3).not.toHaveProperty('consistencyWindowMs')
  })

  it('keeps the top-level window for v0.7.0-alpha.7', () => {
    expect(migratePrefsV13ToV14(v13(12000)).cueConsistencyWindow).toBe(12000)
  })

  it.each([0, 2500, 300000])('copies a top-level window of %i ms', (window) => {
    const out = migratePrefsV13ToV14(v13(window))

    expect(out.cueDomains.yarg.consistencyWindowMs).toBe(window)
  })

  it('copies a top-level window that is not a whole number as the nearest one', () => {
    const out = migratePrefsV13ToV14(v13(1234.6))

    expect(out.cueDomains.yarg.consistencyWindowMs).toBe(1235)
  })

  it.each<[string, unknown]>([
    ['no top-level window', undefined],
    ['a window below 0 ms', -1],
    ['a window above 300000 ms', 300001],
    ['a window that is a string', '12000'],
    ['a window that is null', null],
  ])('leaves the YARG lighting domain on the default under %s', (_, window) => {
    const prefs = v13(window)

    const out = migratePrefsV13ToV14(prefs)

    expect(out).toBe(prefs)
    expect(consistencyWindowOf(repairCueDomains(out).cueDomains.yarg)).toBe(
      CUE_CONSISTENCY_WINDOW_MS_DEFAULT,
    )
  })

  it('keeps a window the YARG lighting domain already stores', () => {
    const prefs = v13(12000)
    prefs.cueDomains.yarg.consistencyWindowMs = 4000

    expect(migratePrefsV13ToV14(prefs)).toBe(prefs)
  })

  it('gives no window to any other domain, and keeps them as stored', () => {
    const prefs = v13(12000)

    const out = migratePrefsV13ToV14(prefs)

    for (const d of CUE_DOMAINS.filter((domain) => domain !== 'yarg')) {
      expect(out.cueDomains[d]).toBe(prefs.cueDomains[d])
      expect(out.cueDomains[d]).not.toHaveProperty('consistencyWindowMs')
    }
  })

  it('keeps every other YARG lighting setting as stored', () => {
    const prefs = v13(12000)
    prefs.cueDomains.yarg.enabledGroups = ['yarg-wash']

    const out = migratePrefsV13ToV14(prefs)

    expect(out.cueDomains.yarg).toEqual({ ...prefs.cueDomains.yarg, consistencyWindowMs: 12000 })
  })

  it('does not change the stored domain it reads', () => {
    const prefs = v13(12000)
    migratePrefsV13ToV14(prefs)
    expect(prefs.cueDomains.yarg.consistencyWindowMs).toBeUndefined()
  })

  it('fills the YARG domain when the RB3 lighting domain is not an object', () => {
    const prefs = v13(12000)
    ;(prefs.cueDomains as Record<string, unknown>).rb3 = []

    const out = migratePrefsV13ToV14(prefs)

    expect(out.cueDomains.yarg.consistencyWindowMs).toBe(12000)
    expect(out.cueDomains.rb3).toEqual([])
  })

  it('leaves the prefs as they are when the YARG lighting domain is not an object', () => {
    const prefs = v13(12000)
    ;(prefs.cueDomains as Record<string, unknown>).yarg = []

    expect(migratePrefsV13ToV14(prefs)).toBe(prefs)
  })
})

describe('the steps before v14', () => {
  it.each<[string, unknown]>([
    ['a v3 file', 3],
    ['a v4 file', 4],
    ['a v5 file', 5],
  ])('leave the YARG lighting domain of %s without a window for the v14 step', (_, version) => {
    const defaults = structuredClone(DEFAULT_PREFERENCES)
    const migrated =
      version === 3
        ? migratePrefsV3ToV4({ cueConsistencyWindow: 12000, clockRate: 10 }, defaults)
        : version === 4
          ? migratePrefsV4ToV5({ cueConsistencyWindow: 12000, clockRate: 10 }, defaults)
          : migratePrefsV5ToV6({ cueConsistencyWindow: 12000, clockRate: 10 }, defaults)

    expect(migrated.cueDomains.yarg.consistencyWindowMs).toBeUndefined()
  })

  it('carry a custom window in a v5 file through to the YARG lighting domain alone', () => {
    const defaults = structuredClone(DEFAULT_PREFERENCES)
    const v6 = migratePrefsV5ToV6({ cueConsistencyWindow: 12000, clockRate: 10 }, defaults)

    const out = migratePrefsV13ToV14(v6)

    expect(out.cueDomains.yarg.consistencyWindowMs).toBe(12000)
    expect(out.cueDomains.rb3.consistencyWindowMs).toBeUndefined()
  })
})

describe('healStoredSenderConfigs', () => {
  it('returns the same object when the stored sACN universe is one the protocol defines', () => {
    const prefs = {
      ...DEFAULT_PREFERENCES,
      sacnConfig: { universe: 4, useUnicast: false },
    } as AppPreferences
    expect(healStoredSenderConfigs(prefs)).toBe(prefs)
  })

  it('returns the same object when nothing stored a sACN block', () => {
    const prefs = { ...DEFAULT_PREFERENCES, sacnConfig: undefined } as AppPreferences
    expect(healStoredSenderConfigs(prefs)).toBe(prefs)
  })

  it('seeds missing Enttec Pro dmxSpeed to the default refresh rate', () => {
    const prefs = {
      ...DEFAULT_PREFERENCES,
      enttecProConfig: { port: 'COM3' },
    } as AppPreferences

    const out = healStoredSenderConfigs(prefs)

    expect(out).not.toBe(prefs)
    expect(out.enttecProConfig?.dmxSpeed).toBe(44)
    expect(out.enttecProConfig?.port).toBe('COM3')
  })

  it('keeps a stored OpenDMX rate below the network floor', () => {
    const prefs = {
      ...DEFAULT_PREFERENCES,
      openDmxConfig: { port: 'COM4', dmxSpeed: 5 },
    } as AppPreferences

    expect(healStoredSenderConfigs(prefs)).toBe(prefs)
  })

  it('brings a stored OpenDMX rate past the ceiling back to 44 Hz', () => {
    const prefs = {
      ...DEFAULT_PREFERENCES,
      openDmxConfig: { port: 'COM4', dmxSpeed: 500 },
    } as AppPreferences

    const out = healStoredSenderConfigs(prefs)

    expect(out.openDmxConfig).toEqual({ port: 'COM4', dmxSpeed: 44 })
  })

  it('seeds a missing OpenDMX rate to the default', () => {
    const prefs = {
      ...DEFAULT_PREFERENCES,
      openDmxConfig: { port: 'COM4' },
    } as AppPreferences

    expect(healStoredSenderConfigs(prefs).openDmxConfig?.dmxSpeed).toBe(44)
  })

  it('brings a stored universe below the range up to the lowest sACN defines', () => {
    const prefs = {
      ...DEFAULT_PREFERENCES,
      yargFallbackCueTimeMs: 9,
      sacnConfig: { universe: 0, useUnicast: true, unicastDestination: '10.0.0.4' },
    } as AppPreferences

    const out = healStoredSenderConfigs(prefs)

    expect(out).not.toBe(prefs)
    expect(out.sacnConfig?.universe).toBe(1)
    expect(out.sacnConfig?.useUnicast).toBe(true)
    expect(out.sacnConfig?.unicastDestination).toBe('10.0.0.4')
    expect(out.yargFallbackCueTimeMs).toBe(9)
  })
})

describe('a stored Art-Net Sub Universe', () => {
  const withArtNet = (artNetConfig: Record<string, unknown>): AppPreferences =>
    ({ ...DEFAULT_PREFERENCES, artNetConfig }) as AppPreferences
  const stored = { host: '10.0.0.5', net: 2, subnet: 1, universe: 3, port: 6454 }

  it.each([
    [3, 0, 3],
    [42, 2, 10],
    [255, 15, 15],
  ])('moves a Sub Universe of %p into Subnet %p and Universe %p', (subuni, subnet, universe) => {
    const out = healStoredSenderConfigs(withArtNet({ ...stored, subuni }))

    expect(out.artNetConfig).toEqual({ ...stored, subnet, universe })
  })

  it.each([0, 256, -1, 'three', null])('drops a Sub Universe of %p', (subuni) => {
    const out = healStoredSenderConfigs(withArtNet({ ...stored, subuni }))

    expect(out.artNetConfig).toEqual(stored)
  })

  it('returns the same object when nothing stored a Sub Universe', () => {
    const prefs = withArtNet(stored)
    expect(healStoredSenderConfigs(prefs)).toBe(prefs)
  })
})

describe('a stored Art-Net address the settings save refuses', () => {
  const withArtNet = (artNetConfig: Record<string, unknown>): AppPreferences =>
    ({ ...DEFAULT_PREFERENCES, artNetConfig }) as AppPreferences
  const stored = { host: '10.0.0.5', net: 2, subnet: 0, universe: 3, port: 6454 }

  it.each([
    [16, 0, 1, 0],
    [20, 0, 1, 4],
    [300, 1, 2, 12],
    [32767, 127, 15, 15],
  ])('moves a Universe of %p into Net %p, Subnet %p and Universe %p', (flat, net, subnet, low) => {
    const out = healStoredSenderConfigs(withArtNet({ ...stored, universe: flat }))

    expect(out.artNetConfig).toEqual({ ...stored, net, subnet, universe: low })
  })

  it.each([
    ['universe', 40000, 0],
    ['universe', 20.5, 0],
    ['universe', -1, 0],
    ['universe', 'twenty', 0],
    ['subnet', 16, 0],
    ['net', 128, 0],
    ['port', 70000, 6454],
  ])('loads a stored %s of %p as its default %p', (field, value, fallback) => {
    const out = healStoredSenderConfigs(withArtNet({ ...stored, [field]: value }))

    expect(out.artNetConfig).toEqual({ ...stored, [field]: fallback })
  })

  it('loads a Universe of 20 as an address the enable payload accepts', () => {
    const out = healStoredSenderConfigs(withArtNet({ ...stored, universe: 20 }))

    expect(validateSenderEnablePayload({ sender: 'artnet', ...out.artNetConfig }).ok).toBe(true)
  })
})

describe('a healed sACN universe starts a sender', () => {
  it('heals a stored zero into a universe the enable payload accepts', () => {
    const prefs = {
      ...DEFAULT_PREFERENCES,
      sacnConfig: { universe: 0, useUnicast: false },
    } as AppPreferences

    const healed = healStoredSenderConfigs(prefs)
    const check = validateSenderEnablePayload({ sender: 'sacn', ...healed.sacnConfig })

    expect(check.ok).toBe(true)
  })
})

describe('healStoredClockRate', () => {
  it('returns the same object when the stored rate is one the clock accepts', () => {
    const prefs = { ...DEFAULT_PREFERENCES, clockRate: 10 } as AppPreferences
    expect(healStoredClockRate(prefs)).toBe(prefs)
  })

  it('brings a rate above the window down to the slowest the clock accepts', () => {
    const prefs = {
      ...DEFAULT_PREFERENCES,
      clockRate: 100,
      yargFallbackCueTimeMs: 4,
    } as AppPreferences

    const out = healStoredClockRate(prefs)

    expect(out).not.toBe(prefs)
    expect(out.clockRate).toBe(50)
    expect(out.yargFallbackCueTimeMs).toBe(4)
  })
})

describe('healStoredAudioGameMode', () => {
  const withGameMode = (audioGameMode: unknown): AppPreferences =>
    ({ ...DEFAULT_PREFERENCES, audioGameMode }) as AppPreferences

  it.each([
    { cueDurationMin: 0.001, cueDurationMax: 20 },
    { cueDurationMin: 5, cueDurationMax: 601 },
    { cueDurationMin: 0, cueDurationMax: 0 },
    { cueDurationMin: 'ten', cueDurationMax: 20 },
    { cueDurationMin: 30, cueDurationMax: 10 },
    { cueDurationMin: 30 },
  ])('restores the default duration range over a stored range of %o', (range) => {
    const out = healStoredAudioGameMode(withGameMode({ enabled: true, ...range }))

    expect(out.audioGameMode).toEqual({ enabled: true, cueDurationMin: 5, cueDurationMax: 20 })
  })

  it('keeps a stored duration range at the ends of 1-600 s', () => {
    const prefs = withGameMode({ enabled: true, cueDurationMin: 1, cueDurationMax: 600 })
    expect(healStoredAudioGameMode(prefs)).toBe(prefs)
  })

  it('returns the same object when no game mode is stored', () => {
    const { audioGameMode: _gameMode, ...rest } = DEFAULT_PREFERENCES
    const prefs: AppPreferences = rest
    expect(healStoredAudioGameMode(prefs)).toBe(prefs)
  })
})

describe('repairCueDomains', () => {
  it.each([
    { cueDurationMin: 0, cueDurationMax: 20 },
    { cueDurationMin: 5, cueDurationMax: 0 },
    { cueDurationMin: -3, cueDurationMax: 2 },
    { cueDurationMin: 0.001, cueDurationMax: 0.001 },
    { cueDurationMin: 5, cueDurationMax: 601 },
  ])('restores the default switch-timer range over a stored range of %o', (range) => {
    const all = createDefaultCueDomains()
    const prefs: AppPreferences = {
      ...DEFAULT_PREFERENCES,
      cueDomains: { ...all, rb3Motion: { ...all.rb3Motion, probabilityPercent: 70, ...range } },
    }

    const out = repairCueDomains(prefs)

    expect(out.cueDomains.rb3Motion.cueDurationMin).toBe(5)
    expect(out.cueDomains.rb3Motion.cueDurationMax).toBe(20)
    expect(out.cueDomains.rb3Motion.probabilityPercent).toBe(70)
  })

  it.each([
    [{ cueDurationMin: 30, cueDurationMax: 10 }, 10, 30],
    [{ cueDurationMin: 30 }, 20, 30],
    [{ cueDurationMax: 2 }, 2, 5],
  ])('puts a stored switch-timer range of %o in order as %p to %p', (range, min, max) => {
    const all = createDefaultCueDomains()
    const rb3Motion = { ...all.rb3Motion, probabilityPercent: 70 }
    delete rb3Motion.cueDurationMin
    delete rb3Motion.cueDurationMax
    const prefs: AppPreferences = {
      ...DEFAULT_PREFERENCES,
      cueDomains: { ...all, rb3Motion: { ...rb3Motion, ...range } },
    }

    const out = repairCueDomains(prefs)

    expect(out.cueDomains.rb3Motion.cueDurationMin).toBe(min)
    expect(out.cueDomains.rb3Motion.cueDurationMax).toBe(max)
    expect(out.cueDomains.rb3Motion.probabilityPercent).toBe(70)
  })

  it.each([
    { cueDurationMin: 0, cueDurationMax: 20 },
    { cueDurationMin: 5, cueDurationMax: 601 },
    { cueDurationMin: 'ten', cueDurationMax: 20 },
  ])('restores the default RB3 lighting switch-timer range over a stored range of %o', (range) => {
    const all = createDefaultCueDomains()
    const prefs = {
      ...DEFAULT_PREFERENCES,
      cueDomains: { ...all, rb3: { ...all.rb3, enabledGroups: ['rb3-glow'], ...range } },
    } as AppPreferences

    const out = repairCueDomains(prefs)

    expect(out.cueDomains.rb3).toMatchObject({
      cueDurationMin: 5,
      cueDurationMax: 20,
      enabledGroups: ['rb3-glow'],
    })
    expect(out.cueDomains.rb3Motion).toBe(prefs.cueDomains.rb3Motion)
  })

  it.each([
    [{ cueDurationMin: 90, cueDurationMax: 30 }, 30, 90],
    [{ cueDurationMin: 30 }, 20, 30],
    [{ cueDurationMax: 2 }, 2, 5],
  ])('puts a stored RB3 lighting range of %o in order as %p to %p', (range, min, max) => {
    const all = createDefaultCueDomains()
    const { cueDurationMin: _min, cueDurationMax: _max, ...rb3 } = all.rb3
    const prefs: AppPreferences = {
      ...DEFAULT_PREFERENCES,
      cueDomains: { ...all, rb3: { ...rb3, ...range } },
    }

    const out = repairCueDomains(prefs)

    expect(out.cueDomains.rb3.cueDurationMin).toBe(min)
    expect(out.cueDomains.rb3.cueDurationMax).toBe(max)
  })

  it('keeps a stored RB3 lighting range that differs from the motion one', () => {
    const all = createDefaultCueDomains()
    const prefs: AppPreferences = {
      ...DEFAULT_PREFERENCES,
      cueDomains: {
        ...all,
        rb3: { ...all.rb3, cueDurationMin: 1, cueDurationMax: 600 },
        rb3Motion: { ...all.rb3Motion, cueDurationMin: 30, cueDurationMax: 90 },
      },
    }

    expect(repairCueDomains(prefs)).toBe(prefs)
  })

  it('keeps a stored switch-timer range at the ends of 1-600 s', () => {
    const all = createDefaultCueDomains()
    const prefs: AppPreferences = {
      ...DEFAULT_PREFERENCES,
      cueDomains: {
        ...all,
        rb3Motion: { ...all.rb3Motion, cueDurationMin: 1, cueDurationMax: 600 },
      },
    }

    expect(repairCueDomains(prefs)).toBe(prefs)
  })

  it('returns the same object when every cue domain is complete', () => {
    const prefs = { ...DEFAULT_PREFERENCES, cueDomains: createDefaultCueDomains() }
    expect(repairCueDomains(prefs)).toBe(prefs)
  })

  it.each<[string, unknown]>([
    ['below 0 ms', -5],
    ['above 300000 ms', 1e9],
    ['a string', '2500'],
    ['null', null],
  ])(
    'gives a YARG lighting domain whose window is %s the default and keeps the rest',
    (_, window) => {
      const all = createDefaultCueDomains()
      const prefs = {
        ...DEFAULT_PREFERENCES,
        cueDomains: {
          ...all,
          yarg: { ...all.yarg, enabledGroups: ['yarg-wash'], consistencyWindowMs: window },
        },
      } as unknown as AppPreferences

      const out = repairCueDomains(prefs)

      expect(out.cueDomains.yarg).toMatchObject({
        consistencyWindowMs: CUE_CONSISTENCY_WINDOW_MS_DEFAULT,
        enabledGroups: ['yarg-wash'],
      })
      expect(out.cueDomains.rb3).toBe(prefs.cueDomains.rb3)
    },
  )

  it.each([0, 300000])('keeps a stored YARG window of %i ms', (window) => {
    const all = createDefaultCueDomains()
    const prefs: AppPreferences = {
      ...DEFAULT_PREFERENCES,
      cueDomains: { ...all, yarg: { ...all.yarg, consistencyWindowMs: window } },
    }

    expect(repairCueDomains(prefs)).toBe(prefs)
  })

  it.each(['audio', 'rb3'] as const)(
    'leaves a window stored on the %s domain, which has none, alone',
    (domain) => {
      const all = createDefaultCueDomains()
      const prefs = {
        ...DEFAULT_PREFERENCES,
        cueDomains: { ...all, [domain]: { ...all[domain], consistencyWindowMs: 'x' } },
      } as unknown as AppPreferences

      expect(repairCueDomains(prefs)).toBe(prefs)
    },
  )

  it('seeds only the missing domains and preserves the rest', () => {
    const all = createDefaultCueDomains()
    const prefs = {
      ...DEFAULT_PREFERENCES,
      yargFallbackCueTimeMs: 9,
      cueDomains: {
        yarg: { ...all.yarg, enabledGroups: ['stagekit', 'mine'] },
        audio: all.audio,
        yargMotion: all.yargMotion,
        audioMotion: all.audioMotion,
      },
    } as unknown as AppPreferences
    const out = repairCueDomains(prefs)
    expect(out).not.toBe(prefs)
    expect(out.yargFallbackCueTimeMs).toBe(9)
    expect(out.cueDomains.yarg.enabledGroups).toEqual(['stagekit', 'mine'])
    expect(out.cueDomains.rb3).toEqual(createDefaultCueDomainPrefs('rb3'))
    expect(out.cueDomains.rb3Motion).toEqual(createDefaultCueDomainPrefs('rb3Motion'))
  })

  it('completes a domain that is present but short of a required key', () => {
    const all = createDefaultCueDomains()
    const prefs = {
      ...DEFAULT_PREFERENCES,
      clockRate: 42,
      cueDomains: {
        ...all,
        rb3Motion: { enabledGroups: ['mine'], selectionMode: 'none' },
      },
    } as unknown as AppPreferences

    const out = repairCueDomains(prefs)

    expect(out.clockRate).toBe(42)
    expect(out.cueDomains.rb3Motion.enabledGroups).toEqual(['mine'])
    expect(out.cueDomains.rb3Motion.selectionMode).toBe('none')
    expect(out.cueDomains.rb3Motion.knownGroups).toEqual([])
    expect(out.cueDomains.rb3Motion.disabledCues).toEqual({})
  })

  it('replaces a required key stored in the wrong shape', () => {
    const all = createDefaultCueDomains()
    const prefs = {
      ...DEFAULT_PREFERENCES,
      cueDomains: {
        ...all,
        audio: { ...all.audio, enabledGroups: 'not-an-array', disabledCues: 7 },
      },
    } as unknown as AppPreferences

    const out = repairCueDomains(prefs)

    expect(out.cueDomains.audio.enabledGroups).toEqual([])
    expect(out.cueDomains.audio.disabledCues).toEqual({})
  })

  it('gives each repaired domain its own disabledCues', () => {
    const all = createDefaultCueDomains()
    const prefs = {
      ...DEFAULT_PREFERENCES,
      cueDomains: { ...all, rb3: {} },
    } as unknown as AppPreferences

    const out = repairCueDomains(prefs)
    out.cueDomains.rb3.disabledCues['group'] = ['cue']

    expect(createDefaultCueDomainPrefs('rb3').disabledCues).toEqual({})
  })

  it('leaves a malformed cueDomains untouched for validation to reject', () => {
    const prefs = { ...DEFAULT_PREFERENCES, cueDomains: null } as unknown as AppPreferences
    expect(repairCueDomains(prefs)).toBe(prefs)
  })
})

describe('applyLegacySenderFlatToNested', () => {
  it('applies straggler flat fields onto existing nested defaults from merge', () => {
    const src: Record<string, unknown> = {
      enttecProPort: 'COM1',
    }
    const out = applyLegacySenderFlatToNested(src, { ...DEFAULT_PREFERENCES })
    expect(out.enttecProConfig?.port).toBe('COM1')
    const src2: Record<string, unknown> = { openDmxPort: 'tty0', openDmxSpeed: 25 }
    const out2 = applyLegacySenderFlatToNested(src2, { ...DEFAULT_PREFERENCES })
    expect(out2.openDmxConfig?.port).toBe('tty0')
    expect(out2.openDmxConfig?.dmxSpeed).toBe(25)
  })
})
