import {
  DEFAULT_PREFERENCES,
  isNoticeId,
  DEFAULT_NOTICE_PREFS,
  type AppPreferences,
} from './configurationDefaults'
import { REQUIRED_PREFERENCE_KEYS } from './configDataValidators'
import {
  applyLegacySenderFlatToNested,
  hasStraySenderFlatKeys,
  LEGACY_FLAT_SENDER_PREF_KEYS,
} from './preferencesMigration'
import {
  normalizeEnttecProDmxSpeedHz,
  normalizeOpenDmxSpeedHz,
} from '../../shared/dmxOutputRefresh'
import { isIPv4 } from 'net'
import { clampSacnUniverse } from '../../shared/sacnUniverse'
import {
  ART_NET_BOUNDS,
  ART_NET_PORT_ADDRESS_MAX,
  type ArtNetBoundedField,
} from '../../shared/artNetAddress'
import { validateNumberInRange } from '../../shared/payloadValidation'
import { ipv4AddressForInterface } from '../../photonics-dmx/senders/sacnInterfaces'
import { isPlainObject } from '../../shared/plainObject'
import { clampClockRateMs } from '../../shared/clockRate'
import { isRb3SwitchTimerBound } from '../../shared/rb3SwitchTimer'
import { isCueConsistencyWindowMs } from '../../shared/cueConsistencyWindow'
import { keptPreferredCueEntries } from '../../shared/preferredCueList'
import { isCueGroupWeights, keptCueGroupWeights } from '../../shared/cueGroupWeights'
import { isAudioGameModeDuration } from '../../shared/audioGameModeDuration'
import { DEFAULT_BRIGHTNESS_LEVELS } from '../../shared/brightnessLevels'
import {
  DEFAULT_AUDIO_CONFIG,
  DEFAULT_AUDIO_IDLE_DETECTION,
} from '../../photonics-dmx/listeners/Audio/AudioConfig'
import {
  DEFAULT_AUDIO_GAME_MODE,
  type AudioIdleDetectionConfig,
} from '../../photonics-dmx/listeners/Audio/AudioTypes'
import { validateAudioConfigPayload } from '../../shared/audioValidation'
import {
  PREFERENCE_BOUNDS,
  clampToRange,
  type PreferenceChoice,
  type PreferenceRange,
} from './preferenceBounds'
import {
  CUE_DOMAINS,
  type CueDomain,
  type CueDomainPrefs,
  createDefaultCueDomainPrefs,
} from './cueDomainTypes'

/**
 * Fills in top-level preferences the schema requires but the stored file does not carry, from a
 * copy of the shipped defaults, so a file predating a newly required key passes validation and
 * keeps the rest of its settings. Returns the input untouched when nothing is missing.
 */
export function seedMissingRequiredPrefs(prefs: AppPreferences): AppPreferences {
  if (prefs == null || typeof prefs !== 'object' || Array.isArray(prefs)) {
    return prefs
  }
  const stored = prefs as unknown as Record<string, unknown>
  const missing = REQUIRED_PREFERENCE_KEYS.filter((key) => stored[key] === undefined)
  if (missing.length === 0) {
    return prefs
  }
  const seeded = { ...stored }
  for (const key of missing) {
    seeded[key] = structuredClone((DEFAULT_PREFERENCES as unknown as Record<string, unknown>)[key])
  }
  return seeded as unknown as AppPreferences
}

/**
 * Brings a stored clock rate back into the window the engine renders effects in, so a file written
 * when the window was wider does not leave the tick slower than any effect can be shown at.
 */
export function healStoredClockRate(prefs: AppPreferences): AppPreferences {
  const stored = prefs?.clockRate
  if (typeof stored !== 'number') {
    return prefs
  }
  const rate = clampClockRateMs(stored)
  if (rate === stored) {
    return prefs
  }
  return { ...prefs, clockRate: rate }
}

/**
 * Gives a stored brightness entry each level it lacks at its default and keeps the levels it holds,
 * and takes the default levels whole for an entry that is not an object, since the engine lights a
 * missing level at 0. The bounds repair then brings each level held into range. A file with no
 * brightness entry is left without one.
 */
export function healStoredBrightness(prefs: AppPreferences): AppPreferences {
  if (!isPlainObject(prefs) || !Object.hasOwn(prefs, 'brightness')) return prefs
  const brightness = prefs.brightness
  if (!isPlainObject(brightness)) return { ...prefs, brightness: { ...DEFAULT_BRIGHTNESS_LEVELS } }
  const levels = Object.keys(DEFAULT_BRIGHTNESS_LEVELS)
  if (levels.every((level) => Object.hasOwn(brightness, level))) return prefs
  return { ...prefs, brightness: { ...DEFAULT_BRIGHTNESS_LEVELS, ...brightness } }
}

/**
 * Marks a stored value with no default to take, which is removed with each object above it that has
 * no default either.
 */
const NO_DEFAULT = Symbol('no default')

function boundValue(
  value: unknown,
  bound: PreferenceRange | PreferenceChoice,
  fallback: unknown,
): unknown {
  if ('choices' in bound) {
    return typeof value === 'string' && bound.choices.includes(value) ? value : bound.fallback
  }
  if (typeof value === 'number' && Number.isFinite(value)) return clampToRange(value, bound)
  return fallback === undefined ? NO_DEFAULT : fallback
}

/**
 * `node` with the value at `keys` within `bound`, copied along the path only where it changes.
 * `fallback` is the default at the same path, and NO_DEFAULT comes back when neither the value at
 * `keys` nor `node` has one.
 */
function boundAt(
  node: unknown,
  fallback: unknown,
  keys: readonly string[],
  bound: PreferenceRange | PreferenceChoice,
): unknown {
  const [key, ...rest] = keys
  if (key === undefined) return boundValue(node, bound, fallback)
  if (!isPlainObject(node)) return node
  let out = node
  for (const k of key === '*' ? Object.keys(node) : [key]) {
    if (!Object.hasOwn(node, k)) continue
    const bounded = boundAt(node[k], isPlainObject(fallback) ? fallback[k] : undefined, rest, bound)
    if (bounded === node[k]) continue
    if (bounded === NO_DEFAULT && fallback === undefined) return NO_DEFAULT
    if (out === node) out = { ...node }
    if (bounded === NO_DEFAULT) delete out[k]
    else out[k] = bounded
  }
  return out
}

/**
 * Brings each stored preference the settings save bounds into that bound, as the save would: a
 * number to the nearest whole one in range, any value outside a set of choices to its fallback. A
 * ranged value that is not a finite number takes its default, and one with no default, such as a
 * window edge, drops the object holding it, so that window opens at its default size. Returns the
 * preferences it was given when nothing changes.
 */
export function healStoredPreferenceBounds(prefs: AppPreferences): AppPreferences {
  if (!isPlainObject(prefs)) return prefs
  const defaults: Record<string, unknown> = { ...DEFAULT_PREFERENCES }
  let next = prefs
  for (const [path, bound] of Object.entries(PREFERENCE_BOUNDS)) {
    const [top = '', ...rest] = path.split('.')
    if (!Object.hasOwn(next, top)) continue
    const bounded = boundAt(next[top], defaults[top], rest, bound)
    if (bounded === next[top]) continue
    next = { ...next, [top]: bounded }
    if (bounded === NO_DEFAULT) delete next[top]
  }
  return next
}

type StoredAudioConfig = NonNullable<AppPreferences['audioConfig']>

function resetAudioField<K extends keyof StoredAudioConfig>(
  config: StoredAudioConfig,
  key: K,
): void {
  config[key] = structuredClone(DEFAULT_AUDIO_CONFIG[key])
}

function resetIdleField<K extends keyof AudioIdleDetectionConfig>(
  idle: AudioIdleDetectionConfig,
  key: K,
): void {
  idle[key] = DEFAULT_AUDIO_IDLE_DETECTION[key]
}

const isAudioField = (key: string): key is keyof StoredAudioConfig =>
  key !== 'enabled' && Object.hasOwn(DEFAULT_AUDIO_CONFIG, key)

const isIdleField = (key: string): key is keyof AudioIdleDetectionConfig =>
  Object.hasOwn(DEFAULT_AUDIO_IDLE_DETECTION, key)

/**
 * Brings each stored audio setting the IPC checks refuse back to its default, one field at a time,
 * since the renderer hands them straight to the analyser. An idle detection field is checked with
 * the defaults standing in for the rest, as the getter fills absent ones in. Fields this build
 * does not know are left alone.
 */
export function healStoredAudioConfig(prefs: AppPreferences): AppPreferences {
  const audioConfig = prefs?.audioConfig
  if (!isPlainObject(audioConfig)) {
    return prefs
  }
  const healed: StoredAudioConfig = { ...audioConfig }
  let changed = false
  for (const [key, value] of Object.entries(audioConfig)) {
    if (!isAudioField(key) || key === 'idleDetection' || value === undefined) continue
    if (!validateAudioConfigPayload({ [key]: value }).ok) {
      resetAudioField(healed, key)
      changed = true
    }
  }
  const idle = audioConfig.idleDetection
  if (idle !== undefined && !isPlainObject(idle)) {
    resetAudioField(healed, 'idleDetection')
    changed = true
  } else if (idle !== undefined) {
    const healedIdle: AudioIdleDetectionConfig = { ...idle }
    for (const [key, value] of Object.entries(idle)) {
      if (!isIdleField(key)) continue
      const candidate = { ...DEFAULT_AUDIO_IDLE_DETECTION, [key]: value }
      if (!validateAudioConfigPayload({ idleDetection: candidate }).ok) {
        resetIdleField(healedIdle, key)
        changed = true
      }
    }
    healed.idleDetection = healedIdle
  }
  return changed ? { ...prefs, audioConfig: healed } : prefs
}

/**
 * Brings each stored notice setting the schema would reject back to its default on its own, and
 * drops each dismissed notice id that is not a notice id, keeping the others, so one bad field or
 * id does not cost the user's notice choice or the ids dismissed.
 */
export function healStoredNotices(prefs: AppPreferences): AppPreferences {
  const notices = prefs?.notices
  if (!isPlainObject(notices)) {
    return prefs
  }
  const next = { ...notices }
  let changed = false
  if ('enabled' in notices && typeof notices.enabled !== 'boolean') {
    next.enabled = DEFAULT_NOTICE_PREFS.enabled
    changed = true
  }
  if ('permissionAnswered' in notices && typeof notices.permissionAnswered !== 'boolean') {
    next.permissionAnswered = DEFAULT_NOTICE_PREFS.permissionAnswered
    changed = true
  }
  const checked = notices.lastCheckedAt
  if ('lastCheckedAt' in notices && checked !== null && typeof checked !== 'string') {
    next.lastCheckedAt = DEFAULT_NOTICE_PREFS.lastCheckedAt
    changed = true
  }
  const ids: unknown = notices.dismissedIds
  if (ids !== undefined && !Array.isArray(ids)) {
    next.dismissedIds = []
    changed = true
  } else if (Array.isArray(ids) && !ids.every(isNoticeId)) {
    next.dismissedIds = ids.filter(isNoticeId)
    changed = true
  }
  return changed ? { ...prefs, notices: next } : prefs
}

/**
 * Gives `effectDebounce`, `complex` and `cueConsistencyWindow`, which v0.7.0-alpha.7 requires to
 * read the file, their defaults when a stored file lacks one or holds one of a type that release
 * refuses, keeping a stored value of the right type.
 */
export function healStoredPreviousReleaseFields(prefs: AppPreferences): AppPreferences {
  if (!isPlainObject(prefs)) {
    return prefs
  }
  const debounceOk = typeof prefs.effectDebounce === 'number'
  const complexOk = typeof prefs.complex === 'boolean'
  const windowOk = typeof prefs.cueConsistencyWindow === 'number'
  if (debounceOk && complexOk && windowOk) {
    return prefs
  }
  return {
    ...prefs,
    effectDebounce: debounceOk ? prefs.effectDebounce : DEFAULT_PREFERENCES.effectDebounce,
    complex: complexOk ? prefs.complex : DEFAULT_PREFERENCES.complex,
    cueConsistencyWindow: windowOk
      ? prefs.cueConsistencyWindow
      : DEFAULT_PREFERENCES.cueConsistencyWindow,
  }
}

/**
 * Brings a stored audio game mode cue duration window back to the default window when a bound is
 * outside 1-600 s or the window is inverted, with an absent bound read as its default. The window
 * is replaced whole, so it stays ordered.
 */
export function healStoredAudioGameMode(prefs: AppPreferences): AppPreferences {
  const gameMode = prefs?.audioGameMode
  if (!isPlainObject(gameMode)) {
    return prefs
  }
  const min = gameMode.cueDurationMin ?? DEFAULT_AUDIO_GAME_MODE.cueDurationMin
  const max = gameMode.cueDurationMax ?? DEFAULT_AUDIO_GAME_MODE.cueDurationMax
  if (isAudioGameModeDuration(min) && isAudioGameModeDuration(max) && min <= max) {
    return prefs
  }
  const healed = {
    ...gameMode,
    cueDurationMin: DEFAULT_AUDIO_GAME_MODE.cueDurationMin,
    cueDurationMax: DEFAULT_AUDIO_GAME_MODE.cueDurationMax,
  }
  return { ...prefs, audioGameMode: healed }
}

/**
 * Folds the flat USB sender keys of a v2 file, `enttecProPort`, `openDmxPort` and `openDmxSpeed`,
 * into `enttecProConfig` and `openDmxConfig` when a later file carries them, as a hand edit can.
 * The sender repairs run on the folded settings after it.
 */
export function foldStraySenderFlatKeys(prefs: AppPreferences): AppPreferences {
  if (!isPlainObject(prefs) || !hasStraySenderFlatKeys(prefs)) {
    return prefs
  }
  const base = { ...prefs }
  for (const key of LEGACY_FLAT_SENDER_PREF_KEYS) {
    delete base[key]
  }
  return applyLegacySenderFlatToNested(prefs, base)
}

/**
 * An Art-Net block with each address field the settings save refuses brought back. A whole Universe
 * from 16 to 32767 is a flat 15-bit Port-Address, so it moves into Net, Subnet and Universe. Any
 * other address field the save refuses takes its default.
 */
function healStoredArtNetAddress<T extends Record<string, unknown>>(artNet: T): T {
  let out = artNet
  const { universe } = artNet
  const flat = typeof universe === 'number' && Number.isInteger(universe)
  if (flat && universe >= 16 && universe <= ART_NET_PORT_ADDRESS_MAX) {
    out = { ...out, net: universe >> 8, subnet: (universe >> 4) & 15, universe: universe & 15 }
  }
  for (const field of Object.keys(ART_NET_BOUNDS) as ArtNetBoundedField[]) {
    const value = out[field]
    if (value === undefined || value === null) continue
    const { min, max } = ART_NET_BOUNDS[field]
    if (validateNumberInRange(value, min, max, field, { integer: true }).ok) continue
    out = { ...out, [field]: DEFAULT_PREFERENCES.artNetConfig?.[field] }
  }
  return out
}

/**
 * Brings stored sender settings that the drivers cannot use back into range.
 *
 * A universe outside what sACN defines makes the sender throw as it is built, which leaves the
 * output off on this launch and every later one. An sACN interface held as a name or a non-IPv4
 * address moves onto that interface's IPv4 address when this machine has it. An Art-Net Sub
 * Universe from 1 to 255 is the port address's low byte, so it moves into Subnet and Universe, and
 * any other one is dropped. An Art-Net address field the settings save refuses is brought back
 * after it. A missing USB sender rate takes its default, which moves an Enttec Pro file from a
 * build with no rate setting from 20 Hz to 44 Hz. Returns the preferences it was given when there
 * is nothing to bring back, so a load that changes nothing is not written out again.
 */
export function healStoredSenderConfigs(prefs: AppPreferences): AppPreferences {
  let next = prefs

  const sacn = next?.sacnConfig
  if (isPlainObject(sacn) && typeof sacn.universe === 'number') {
    const universe = clampSacnUniverse(sacn.universe)
    if (universe !== sacn.universe) {
      next = { ...next, sacnConfig: { ...sacn, universe } }
    }
  }

  const iface = next?.sacnConfig?.networkInterface
  if (isPlainObject(next?.sacnConfig) && typeof iface === 'string') {
    const trimmed = iface.trim()
    // A name for an adapter that is unplugged now is still the user's choice, so it stays until
    // it resolves, and the sACN start refuses it meanwhile.
    const address =
      trimmed !== '' && !isIPv4(trimmed) ? ipv4AddressForInterface(trimmed) : undefined
    if (address !== undefined) {
      next = { ...next, sacnConfig: { ...next.sacnConfig, networkInterface: address } }
    }
  }

  const artNet = next?.artNetConfig
  if (isPlainObject(artNet) && 'subuni' in artNet) {
    const { subuni, ...rest } = artNet
    const folded = typeof subuni === 'number' && Number.isFinite(subuni) ? Math.round(subuni) : 0
    const fits = folded >= 1 && folded <= 255
    const address = fits ? { subnet: folded >> 4, universe: folded & 15 } : {}
    next = { ...next, artNetConfig: { ...rest, ...address } }
  }

  const artNetAddress = next?.artNetConfig
  if (isPlainObject(artNetAddress)) {
    const healed = healStoredArtNetAddress(artNetAddress)
    if (healed !== artNetAddress) next = { ...next, artNetConfig: healed }
  }

  const enttec = next?.enttecProConfig
  if (isPlainObject(enttec)) {
    const dmxSpeed = normalizeEnttecProDmxSpeedHz(enttec.dmxSpeed)
    if (enttec.dmxSpeed !== dmxSpeed) {
      next = { ...next, enttecProConfig: { ...enttec, dmxSpeed } }
    }
  }

  const openDmx = next?.openDmxConfig
  if (isPlainObject(openDmx)) {
    const dmxSpeed = normalizeOpenDmxSpeedHz(openDmx.dmxSpeed)
    if (openDmx.dmxSpeed !== dmxSpeed) {
      next = { ...next, openDmxConfig: { ...openDmx, dmxSpeed } }
    }
  }

  return next
}

/**
 * Whether a stored domain carries the three keys the schema requires, in the shapes it requires.
 * Anything else has to be repaired before validation, or the whole file is moved aside for it.
 */
function cueDomainIsComplete(stored: unknown): boolean {
  if (!isPlainObject(stored)) {
    return false
  }
  return (
    Array.isArray(stored.enabledGroups) &&
    Array.isArray(stored.knownGroups) &&
    isPlainObject(stored.disabledCues)
  )
}

/** Whether a stored domain carries a switch-timer bound outside the switch timer's range. */
function hasBadDwell(stored: unknown): boolean {
  if (!isPlainObject(stored)) return false
  return [stored.cueDurationMin, stored.cueDurationMax].some(
    (bound) => bound !== undefined && !isRb3SwitchTimerBound(bound),
  )
}

/**
 * Whether a stored domain's switch-timer range is inverted, with an absent bound read as the
 * domain's default.
 */
function hasInvertedDwell(domain: CueDomain, stored: unknown): boolean {
  if (!isPlainObject(stored)) return false
  const defaults = createDefaultCueDomainPrefs(domain)
  const min = stored.cueDurationMin ?? defaults.cueDurationMin
  const max = stored.cueDurationMax ?? defaults.cueDurationMax
  return typeof min === 'number' && typeof max === 'number' && min > max
}

/** Whether the stored YARG lighting domain carries a consistency window outside 0 to 300000 ms. */
function hasBadConsistencyWindow(domain: CueDomain, stored: unknown): boolean {
  return (
    domain === 'yarg' &&
    isPlainObject(stored) &&
    stored.consistencyWindowMs !== undefined &&
    !isCueConsistencyWindowMs(stored.consistencyWindowMs)
  )
}

/** Whether a stored domain carries a Preferred Cue List with anything it cannot keep. */
function hasBadPreferredCueList(stored: unknown): boolean {
  if (!isPlainObject(stored) || stored.preferredCueList === undefined) return false
  const list = stored.preferredCueList
  return !Array.isArray(list) || keptPreferredCueEntries(list)?.length !== list.length
}

/** Whether a stored domain carries group weights with anything it cannot keep. */
function hasBadGroupWeights(stored: unknown): boolean {
  return (
    isPlainObject(stored) &&
    stored.groupWeights !== undefined &&
    !isCueGroupWeights(stored.groupWeights)
  )
}

/**
 * A complete domain built from what was stored, with anything absent or the wrong shape taken from
 * the defaults. Every value is freshly allocated, so nothing here aliases DEFAULT_PREFERENCES.
 */
function repairCueDomain(domain: CueDomain, stored: unknown): CueDomainPrefs {
  if (!isPlainObject(stored)) {
    return createDefaultCueDomainPrefs(domain)
  }
  const overrides: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(stored)) {
    if (value !== undefined) {
      overrides[key] = value
    }
  }
  // Dropping a bad value lets the default take its place, since spreading undefined over a default
  // would reinstate the missing key rather than fill it.
  if (!Array.isArray(overrides.enabledGroups)) {
    delete overrides.enabledGroups
  }
  if (!Array.isArray(overrides.knownGroups)) {
    delete overrides.knownGroups
  }
  if (!isPlainObject(overrides.disabledCues)) {
    delete overrides.disabledCues
  }
  // A range with a bad bound takes the default range whole, so it stays ordered.
  if (hasBadDwell(overrides)) {
    delete overrides.cueDurationMin
    delete overrides.cueDurationMax
  }
  if (hasBadConsistencyWindow(domain, overrides)) {
    delete overrides.consistencyWindowMs
  }
  if (overrides.preferredCueList !== undefined) {
    const kept = keptPreferredCueEntries(overrides.preferredCueList)
    if (kept === null) delete overrides.preferredCueList
    else overrides.preferredCueList = kept
  }
  if (overrides.groupWeights !== undefined) {
    const kept = keptCueGroupWeights(overrides.groupWeights)
    if (kept === null) delete overrides.groupWeights
    else overrides.groupWeights = kept
  }
  const repaired = createDefaultCueDomainPrefs(domain, overrides as Partial<CueDomainPrefs>)
  const { cueDurationMin: min, cueDurationMax: max } = repaired
  // An inverted range is put in order, as the switch-timer save puts it.
  if (min !== undefined && max !== undefined && min > max) {
    repaired.cueDurationMin = max
    repaired.cueDurationMax = min
  }
  return repaired
}

/**
 * Load-time repair for cue domains, so a shortfall in one domain cannot cost the user every
 * setting in the file.
 *
 * AJV requires all six domains and, inside each, `enabledGroups`, `knownGroups` and `disabledCues`.
 * A domain that is absent, incomplete, or carrying one of those in the wrong shape fails that check
 * and sends the whole prefs.json to corrupt-recovery, which renames it aside and writes defaults.
 * The shortfalls that get here are a domain added to `CUE_DOMAINS` after the file was written, a
 * write interrupted part way, a hand edit, and any future addition to the required list. A domain
 * whose switch-timer range has a bound outside 1-600 s takes the default range, an inverted range
 * is put in order, a YARG consistency window outside 0 to 300000 ms takes the default, and a
 * Preferred Cue List and group weights keep only the entries they can.
 *
 * Returns the same object when no domain needs repair, because `ConfigFile` compares by
 * reference to decide whether to persist and a fresh object every load would rewrite the file every
 * launch. A malformed `cueDomains` (not an object at all) is left untouched so a wholly-corrupt
 * file still falls through to validation.
 */
export function repairCueDomains(prefs: AppPreferences): AppPreferences {
  const domains = prefs?.cueDomains as Record<string, unknown> | undefined
  if (!isPlainObject(domains)) {
    return prefs
  }
  const needsRepair = CUE_DOMAINS.filter(
    (d) =>
      !cueDomainIsComplete(domains[d]) ||
      hasBadDwell(domains[d]) ||
      hasInvertedDwell(d, domains[d]) ||
      hasBadConsistencyWindow(d, domains[d]) ||
      hasBadPreferredCueList(domains[d]) ||
      hasBadGroupWeights(domains[d]),
  )
  if (needsRepair.length === 0) {
    return prefs
  }
  const repaired = { ...(domains as Record<CueDomain, CueDomainPrefs>) }
  for (const d of needsRepair) {
    repaired[d] = repairCueDomain(d, domains[d])
  }
  return { ...prefs, cueDomains: repaired }
}
