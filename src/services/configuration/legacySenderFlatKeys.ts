/**
 * The v2 flat USB sender fields and their move into the nested sender configs, which the v3 to v4
 * migration and every load's repair both run.
 */
import { DEFAULT_PREFERENCES, type AppPreferences } from './configurationDefaults'

/**
 * v2 flat USB sender fields, merged into `enttecProConfig` / `openDmxConfig` (never left top-level
 * in v4).
 */
export const LEGACY_FLAT_SENDER_PREF_KEYS = new Set<string>([
  'enttecProPort',
  'openDmxPort',
  'openDmxSpeed',
])

/**
 * Merges legacy flat Enttec / OpenDMX port fields from `src` into nested config on `out`.
 * Does not copy `enttecProPort` / `openDmxPort` / `openDmxSpeed` to the return value; callers
 * use this after excluding those keys from top-level `pick` merge, or to fix straggler v4 files.
 */
export function applyLegacySenderFlatToNested(
  src: Record<string, unknown>,
  out: AppPreferences,
): AppPreferences {
  const defaultEnttec: NonNullable<AppPreferences['enttecProConfig']> = {
    port: DEFAULT_PREFERENCES.enttecProConfig!.port,
    dmxSpeed: DEFAULT_PREFERENCES.enttecProConfig!.dmxSpeed,
  }
  const defaultOpen: NonNullable<AppPreferences['openDmxConfig']> = {
    port: DEFAULT_PREFERENCES.openDmxConfig!.port,
    dmxSpeed: DEFAULT_PREFERENCES.openDmxConfig!.dmxSpeed,
  }

  const next: AppPreferences = { ...out }

  const enttec = next.enttecProConfig
  if (!enttec) {
    const port = typeof src.enttecProPort === 'string' ? src.enttecProPort : ''
    next.enttecProConfig = { ...defaultEnttec, port }
  } else if (typeof enttec.port !== 'string') {
    const legacyPort = typeof src.enttecProPort === 'string' ? src.enttecProPort : ''
    next.enttecProConfig = {
      ...defaultEnttec,
      ...enttec,
      port: typeof enttec.port === 'string' ? enttec.port : legacyPort,
    }
  } else if (
    enttec.port === '' &&
    typeof src.enttecProPort === 'string' &&
    src.enttecProPort.length > 0
  ) {
    next.enttecProConfig = { ...enttec, port: src.enttecProPort }
  }

  const legacyDmxPort = src.openDmxPort
  const legacySpeed = src.openDmxSpeed
  const o = next.openDmxConfig
    ? { ...next.openDmxConfig }
    : { port: defaultOpen.port, dmxSpeed: defaultOpen.dmxSpeed }
  if (typeof o.port !== 'string') {
    o.port = typeof legacyDmxPort === 'string' ? legacyDmxPort : defaultOpen.port
  } else if (o.port === '' && typeof legacyDmxPort === 'string' && legacyDmxPort.length > 0) {
    o.port = legacyDmxPort
  }
  if (typeof o.dmxSpeed !== 'number' || Number.isNaN(o.dmxSpeed)) {
    o.dmxSpeed =
      typeof legacySpeed === 'number' && !Number.isNaN(legacySpeed)
        ? Math.round(legacySpeed)
        : defaultOpen.dmxSpeed
  } else if (
    o.dmxSpeed === defaultOpen.dmxSpeed &&
    typeof legacySpeed === 'number' &&
    !Number.isNaN(legacySpeed)
  ) {
    o.dmxSpeed = Math.round(legacySpeed)
  }
  next.openDmxConfig = o

  return next
}

export function hasStraySenderFlatKeys(legacy: Record<string, unknown>): boolean {
  for (const k of LEGACY_FLAT_SENDER_PREF_KEYS) {
    if (k in legacy) {
      return true
    }
  }
  return false
}
