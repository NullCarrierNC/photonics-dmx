import { ConfigFile, type ConfigFileHooks } from './ConfigFile'
import type { AppPreferences } from './configurationDefaults'
import { DEFAULT_PREFERENCES } from './configurationDefaults'
import {
  migratePrefsV3ToV4,
  migratePrefsV4ToV5,
  migratePrefsV5ToV6,
  migratePrefsV6ToV7,
  migratePrefsV7ToV8,
  migratePrefsV8ToV9,
  migratePrefsV9ToV10,
  migratePrefsV10ToV11,
} from './preferencesMigration'
import {
  foldStraySenderFlatKeys,
  healStoredAudioConfig,
  healStoredAudioGameMode,
  healStoredClockRate,
  healStoredNotices,
  healStoredPreferenceBounds,
  healStoredSenderConfigs,
  repairCueDomains,
  seedMissingRequiredPrefs,
} from './preferencesLoadRepair'
import { validateAppPreferencesData } from './configDataValidators'
import { repairInvalidPreferenceFields } from './preferencesFieldRepair'
import { isPlainObject } from '../../shared/plainObject'

/**
 * App preferences (prefs.json) with v3 → v4 migration into `cueDomains`, a one-time v4 → v5 refresh
 * of the settings whose shipped defaults changed, a v5 → v6 seeding of the `rb3` / `rb3Motion` cue
 * domains for files that predate them, a one-time v6 → v7 move onto RB3 cue mode, a v7 → v8
 * drop of two settings nothing reads, a one-time v8 → v9 move of a consistency window still at
 * its old default onto the new one, a one-time v9 → v10 move of a YARG cue max lifetime still at
 * its old off value onto the new default, and a one-time v10 → v11 move of a High brightness still
 * at its old default onto the new one. On every load, top-level keys the schema requires are
 * seeded from the defaults and every cue domain is completed, so a file short of one of them keeps
 * the rest of its settings and stays where it is. Every value the settings save bounds loads as
 * the value the save would write. A v2 flat USB sender key a later file carries is folded into the
 * nested sender settings. Stored values a driver or the engine cannot use, a sender configuration,
 * the clock rate, an audio game mode duration window or an audio setting, come back into range in
 * the same pass, a notice setting the schema rejects goes back to its default on its own, and a
 * dismissed notice id that is not one is dropped. Last, any value the schema still rejects goes
 * back to its default, and the file is moved aside only when that is not enough. Every repair is
 * silent, and only a file moved aside is reported.
 */
export class PreferencesConfigFile extends ConfigFile<AppPreferences> {
  constructor(hooks: ConfigFileHooks<AppPreferences> = {}) {
    super('prefs.json', DEFAULT_PREFERENCES, 11, {
      validate: validateAppPreferencesData,
      normalizeLoaded: (data) =>
        repairInvalidPreferenceFields(
          healStoredNotices(
            healStoredAudioConfig(
              healStoredAudioGameMode(
                healStoredClockRate(
                  healStoredSenderConfigs(
                    foldStraySenderFlatKeys(
                      healStoredPreferenceBounds(repairCueDomains(seedMissingRequiredPrefs(data))),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ...hooks,
    })
  }

  protected override applyMigration(
    data: AppPreferences,
    fromVersion: number,
    toVersion: number,
  ): AppPreferences {
    // Settings that are not an object hold nothing to carry forward, so the load sets the file
    // aside and reports it.
    if (!isPlainObject(data)) {
      throw new Error(`prefs data at version ${fromVersion} is not an object`)
    }
    // The migrations build on the defaults they are given, so each step gets its own copy.
    if (fromVersion === 3 && toVersion === 4) {
      return migratePrefsV3ToV4(data as unknown, structuredClone(DEFAULT_PREFERENCES))
    }
    if (fromVersion === 4 && toVersion === 5) {
      return migratePrefsV4ToV5(data as unknown, structuredClone(DEFAULT_PREFERENCES))
    }
    if (fromVersion === 5 && toVersion === 6) {
      return migratePrefsV5ToV6(data as unknown, structuredClone(DEFAULT_PREFERENCES))
    }
    if (fromVersion === 6 && toVersion === 7) {
      return migratePrefsV6ToV7(data)
    }
    if (fromVersion === 7 && toVersion === 8) {
      return migratePrefsV7ToV8(data)
    }
    if (fromVersion === 8 && toVersion === 9) {
      return migratePrefsV8ToV9(data)
    }
    if (fromVersion === 9 && toVersion === 10) {
      return migratePrefsV9ToV10(data)
    }
    if (fromVersion === 10 && toVersion === 11) {
      return migratePrefsV10ToV11(data)
    }
    return data
  }
}
