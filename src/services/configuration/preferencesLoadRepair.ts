import { DEFAULT_PREFERENCES, isNoticeId, type AppPreferences } from './configurationDefaults'
import { REQUIRED_PREFERENCE_KEYS } from './configDataValidators'
import {
  normalizeEnttecProDmxSpeedHz,
  normalizeOpenDmxSpeedHz,
} from '../../shared/dmxOutputRefresh'
import { isIPv4 } from 'net'
import type { ConfigRepairReport } from './configCorruptTypes'
import { clampSacnUniverse } from '../../shared/sacnUniverse'
import { ipv4AddressForInterface } from '../../photonics-dmx/senders/sacnInterfaces'
import { isPlainObject } from '../../shared/plainObject'
import { clampClockRateMs } from '../../shared/clockRate'
import { isRb3SwitchTimerBound } from '../../shared/rb3SwitchTimer'
import { isAudioGameModeDuration } from '../../shared/audioGameModeDuration'
import { isBrightness, isColor } from '../../photonics-dmx/types'
import { DEFAULT_AUDIO_IDLE_DETECTION } from '../../photonics-dmx/listeners/Audio/AudioConfig'
import { DEFAULT_AUDIO_GAME_MODE } from '../../photonics-dmx/listeners/Audio/AudioTypes'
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
 *
 * @param report Told the rate changed, when it did.
 */
export function healStoredClockRate(
  prefs: AppPreferences,
  report?: ConfigRepairReport,
): AppPreferences {
  const stored = prefs?.clockRate
  if (typeof stored !== 'number') {
    return prefs
  }
  const rate = clampClockRateMs(stored)
  if (rate === stored) {
    return prefs
  }
  report?.('Adjusted: clockRate', 'adjusted')
  return { ...prefs, clockRate: rate }
}

/**
 * Brings a stored audio idle colour or brightness this build does not know back to its default.
 * Both reach the idle look's colour lookup, which has no reading for a name it does not know.
 *
 * @param report Told which fields were reset, when any were.
 */
export function healStoredAudioIdleLook(
  prefs: AppPreferences,
  report?: (message: string) => void,
): AppPreferences {
  const audioConfig = prefs?.audioConfig
  const idle = audioConfig?.idleDetection
  if (!isPlainObject(idle)) {
    return prefs
  }
  const healed = { ...idle }
  const reset: string[] = []
  if (idle.idleColor !== undefined && !isColor(idle.idleColor)) {
    healed.idleColor = DEFAULT_AUDIO_IDLE_DETECTION.idleColor
    reset.push('audioConfig.idleDetection.idleColor')
  }
  if (idle.idleBrightness !== undefined && !isBrightness(idle.idleBrightness)) {
    healed.idleBrightness = DEFAULT_AUDIO_IDLE_DETECTION.idleBrightness
    reset.push('audioConfig.idleDetection.idleBrightness')
  }
  if (reset.length === 0) {
    return prefs
  }
  report?.(`Reset to default: ${reset.join(', ')}`)
  return { ...prefs, audioConfig: { ...audioConfig, idleDetection: healed } }
}

/**
 * Drops each stored dismissed notice id that is not a notice id, keeping the others and the rest of
 * the notice settings, so one bad id does not cost the user's notice choice.
 *
 * @param report Told which ids were dropped, when any were.
 */
export function healStoredNoticeIds(
  prefs: AppPreferences,
  report?: ConfigRepairReport,
): AppPreferences {
  const notices = prefs?.notices
  if (!isPlainObject(notices) || !Array.isArray(notices.dismissedIds)) {
    return prefs
  }
  const ids: unknown[] = notices.dismissedIds
  const bad = ids.flatMap((id, i) => (isNoticeId(id) ? [] : [`notices.dismissedIds[${i}]`]))
  if (bad.length === 0) {
    return prefs
  }
  report?.(
    `${bad.join(', ')} ${bad.length === 1 ? 'is not a notice id' : 'are not notice ids'}`,
    'dropped',
  )
  return { ...prefs, notices: { ...notices, dismissedIds: ids.filter(isNoticeId) } }
}

/**
 * Brings a stored audio game mode cue duration window back to the default window when a bound is
 * outside 1-600 s or the window is inverted, with an absent bound read as its default. The window
 * is replaced whole, so it stays ordered.
 *
 * @param report Told the window was reset, when it was.
 */
export function healStoredAudioGameMode(
  prefs: AppPreferences,
  report?: ConfigRepairReport,
): AppPreferences {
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
  report?.('Reset to default: audioGameMode.cueDurationMin, audioGameMode.cueDurationMax')
  return { ...prefs, audioGameMode: healed }
}

/**
 * Brings stored sender settings that the drivers cannot use back into range.
 *
 * A universe outside what sACN defines makes the sender throw as it is built, which leaves the
 * output off on this launch and every later one. An sACN interface held as a name or a non-IPv4
 * address moves onto that interface's IPv4 address, or back to the system choice when this machine
 * has no such interface. An Art-Net Sub Universe from 1 to 255 is the port address's low byte, so
 * it moves into Subnet and Universe, and any other one is dropped. Returns the preferences it was
 * given when there is nothing to bring back, so a load that changes nothing is not written out
 * again.
 *
 * @param report Told which stored fields changed, one message for each kind of change. A missing
 * Open DMX rate seeded with its default and a Sub Universe the sender ignored change nothing it
 * sends. A missing Enttec Pro rate is seeded with its default unreported, which moves a file from
 * a build with no Enttec rate setting from 20 Hz to 40 Hz.
 */
export function healStoredSenderConfigs(
  prefs: AppPreferences,
  report?: ConfigRepairReport,
): AppPreferences {
  let next = prefs
  const adjusted: string[] = []
  const dropped: string[] = []

  const sacn = next?.sacnConfig
  if (isPlainObject(sacn) && typeof sacn.universe === 'number') {
    const universe = clampSacnUniverse(sacn.universe)
    if (universe !== sacn.universe) {
      next = { ...next, sacnConfig: { ...sacn, universe } }
      adjusted.push('sacnConfig.universe')
    }
  }

  const iface = next?.sacnConfig?.networkInterface
  if (isPlainObject(next?.sacnConfig) && typeof iface === 'string') {
    const trimmed = iface.trim()
    if (trimmed !== '' && !isIPv4(trimmed)) {
      const address = ipv4AddressForInterface(trimmed)
      if (address === undefined) {
        report?.('Reset to default: sacnConfig.networkInterface')
      } else {
        adjusted.push('sacnConfig.networkInterface')
      }
      next = { ...next, sacnConfig: { ...next.sacnConfig, networkInterface: address ?? '' } }
    }
  }

  const artNet = next?.artNetConfig
  if (isPlainObject(artNet) && 'subuni' in artNet) {
    const { subuni, ...rest } = artNet
    const folded = typeof subuni === 'number' && Number.isFinite(subuni) ? Math.round(subuni) : 0
    const fits = folded >= 1 && folded <= 255
    const address = fits ? { subnet: folded >> 4, universe: folded & 15 } : {}
    next = { ...next, artNetConfig: { ...rest, ...address } }
    // A falsy Sub Universe is one dmxnet ignores, so dropping it moves no address.
    if (fits) adjusted.push('artNetConfig.subuni')
    else if (subuni) dropped.push('artNetConfig.subuni')
  }

  const enttec = next?.enttecProConfig
  if (isPlainObject(enttec)) {
    const dmxSpeed = normalizeEnttecProDmxSpeedHz(enttec.dmxSpeed)
    if (enttec.dmxSpeed !== dmxSpeed) {
      next = { ...next, enttecProConfig: { ...enttec, dmxSpeed } }
      if (enttec.dmxSpeed !== undefined) adjusted.push('enttecProConfig.dmxSpeed')
    }
  }

  const openDmx = next?.openDmxConfig
  if (isPlainObject(openDmx)) {
    const dmxSpeed = normalizeOpenDmxSpeedHz(openDmx.dmxSpeed)
    if (openDmx.dmxSpeed !== dmxSpeed) {
      next = { ...next, openDmxConfig: { ...openDmx, dmxSpeed } }
      if (openDmx.dmxSpeed !== undefined) adjusted.push('openDmxConfig.dmxSpeed')
    }
  }

  if (adjusted.length > 0) report?.(`Adjusted: ${adjusted.join(', ')}`, 'adjusted')
  if (dropped.length > 0) report?.(dropped.join(', '), 'dropped')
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
  return createDefaultCueDomainPrefs(domain, overrides as Partial<CueDomainPrefs>)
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
 * whose switch-timer range has a bound outside 1-600 s takes the default range.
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
    (d) => !cueDomainIsComplete(domains[d]) || hasBadDwell(domains[d]),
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
