/**
 * Migrations checked at every launch, once each config file is open and before anything reads them.
 *
 * These are shape migrations that `ConfigFile.applyMigration` cannot do on its own, either because
 * they span two files or because they need data the envelope migration has no access to. Each takes
 * the files it touches rather than the whole manager.
 */
import type { ConfigFile } from './ConfigFile'
import type { PreferencesConfigFile } from './PreferencesConfigFile'
import type { AppPreferences } from './configurationDefaults'
import {
  applyLegacySenderFlatToNested,
  hasStraySenderFlatKeys,
  LEGACY_FLAT_SENDER_PREF_KEYS,
} from './preferencesMigration'
import { migrateLightingConfiguration } from '../../photonics-dmx/helpers/lightingConfigMigration'
import {
  ConfigStrobeType,
  type DmxFixture,
  type DmxRig,
  type DmxRigsConfig,
  type LightingConfiguration,
} from '../../photonics-dmx/types'
import { createLogger } from '../../shared/logger'

const log = createLogger('ConfigurationManager')

/** The user-defined fixture library, as persisted. */
export interface UserLightsConfig {
  lights: DmxFixture[]
}

/**
 * The rig-config migrations (mount backfill, light count) for the standalone lighting layout, which
 * is still served to the renderer and seeds the default rig on first run. The legacy `front-back`
 * rename is left to the rigs' v1 migration, which applies it to the rig this layout seeds.
 */
export function migrateLightingLayoutFixtureSchema(
  lightingLayout: ConfigFile<LightingConfiguration>,
): void {
  const current = lightingLayout.get()
  if (!current) {
    return
  }
  const { config, changed } = migrateLightingConfiguration(current, { skipLegacyRename: true })
  if (!changed) {
    return
  }
  lightingLayout.applyLoadMigration(config)
  log.info('[Photonics Config] Migrated the lighting layout')
}

/**
 * v4+ prefs already nest USB sender config. If `enttecProPort` / `openDmxPort` / `openDmxSpeed`
 * appear (e.g. manual file edit or pre-v4 stragglers), fold them into `enttecProConfig` and
 * `openDmxConfig` and persist. Normal migration runs in PreferencesConfigFile v3→v4.
 */
export function normalizeStraySenderFlatKeys(preferences: PreferencesConfigFile): void {
  const full = { ...preferences.get() } as unknown as Record<string, unknown>
  if (!hasStraySenderFlatKeys(full)) {
    return
  }

  const base = { ...preferences.get() } as AppPreferences
  for (const k of LEGACY_FLAT_SENDER_PREF_KEYS) {
    delete (base as unknown as Record<string, unknown>)[k]
  }
  const next = applyLegacySenderFlatToNested(full, base)
  preferences.applyLoadMigration(next)
}

/**
 * Builds the first rig from the lighting layout of a build that predates rigs. It runs only at the
 * launch that finds no rigs file at all, so a rigs file emptied by the user, or set aside as
 * corrupt, never brings the old layout back.
 */
export function migrateToDmxRigs(
  lightingLayout: ConfigFile<LightingConfiguration>,
  dmxRigs: ConfigFile<DmxRigsConfig>,
): void {
  if (dmxRigs.wasFoundAtLoad()) {
    return
  }

  // Check if we have an existing layout to migrate
  const existingLayout = lightingLayout.get() ?? ({} as LightingConfiguration)
  const safeLayout: LightingConfiguration = {
    numLights: existingLayout.numLights ?? 0,
    lightLayout: existingLayout.lightLayout ?? { id: 'default-layout', label: 'Default Layout' },
    strobeType: existingLayout.strobeType ?? ConfigStrobeType.None,
    frontLights: Array.isArray(existingLayout.frontLights) ? existingLayout.frontLights : [],
    backLights: Array.isArray(existingLayout.backLights) ? existingLayout.backLights : [],
    strobeLights: Array.isArray(existingLayout.strobeLights) ? existingLayout.strobeLights : [],
  }

  // Only migrate if layout has actual lights configured
  if (
    safeLayout.numLights > 0 ||
    safeLayout.frontLights.length > 0 ||
    safeLayout.backLights.length > 0 ||
    safeLayout.strobeLights.length > 0
  ) {
    const defaultRig: DmxRig = {
      id: crypto.randomUUID(),
      name: 'Default Rig',
      active: true,
      config: safeLayout,
    }

    // Unstamped, so the rigs migration applies the legacy `front-back` rename to it.
    dmxRigs.applyLoadMigration({ rigs: [defaultRig] })
    log.info('[Photonics Config] Migrated existing layout to default DMX rig')
  }
}

/** Every config file the startup migrations touch. */
export interface MigratableConfigFiles {
  preferences: PreferencesConfigFile
  lightingLayout: ConfigFile<LightingConfiguration>
  dmxRigs: ConfigFile<DmxRigsConfig>
}

/**
 * Runs every startup migration in order. The rig migration reads the layout after the layout's own
 * migration has run.
 */
export function runStartupMigrations(files: MigratableConfigFiles): void {
  migrateLightingLayoutFixtureSchema(files.lightingLayout)
  normalizeStraySenderFlatKeys(files.preferences)
  migrateToDmxRigs(files.lightingLayout, files.dmxRigs)
}
