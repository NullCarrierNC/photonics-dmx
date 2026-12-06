import { ConfigFile, type ConfigFileHooks } from './ConfigFile'
import type { AppPreferences } from './configurationDefaults'
import { DEFAULT_PREFERENCES } from './configurationDefaults'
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
} from './preferencesMigration'
import {
  foldStraySenderFlatKeys,
  healStoredAudioConfig,
  healStoredAudioGameMode,
  healStoredBrightness,
  healStoredClockRate,
  healStoredNotices,
  healStoredPreferenceBounds,
  healStoredPreviousReleaseFields,
  healStoredSenderConfigs,
  repairCueDomains,
  seedMissingRequiredPrefs,
} from './preferencesLoadRepair'
import { validateAppPreferencesData } from './configDataValidators'
import { repairInvalidPreferenceFields } from './preferencesFieldRepair'
import { isPlainObject } from '../../shared/plainObject'
import { isStoredVersion } from './configFileEnvelope'

/** The settings version this build reads and writes. */
const PREFS_VERSION = 14

/**
 * The settings version a file's data carries, when it is a whole number from 0 up. Any other value
 * is ignored, and the file's own version stands.
 */
function storedPrefsVersion(data: unknown): number | undefined {
  const stored = isPlainObject(data) ? data.prefsVersion : undefined
  return isStoredVersion(stored) ? stored : undefined
}

/**
 * App preferences (prefs.json). A load migrates from the higher of the file's and the data's
 * settings version, repairs what it can in place, silently, and moves the file aside only when
 * the repaired data fails validation. Each save stamps the settings version in the data too, and
 * data stamped above this build's version holds the file as a newer build's.
 */
export class PreferencesConfigFile extends ConfigFile<AppPreferences> {
  constructor(hooks: ConfigFileHooks<AppPreferences> = {}) {
    super('prefs.json', DEFAULT_PREFERENCES, PREFS_VERSION, {
      validate: validateAppPreferencesData,
      dataVersions: [
        {
          of: storedPrefsVersion,
          readsUpTo: PREFS_VERSION,
          stamp: (data) => ({ ...data, prefsVersion: PREFS_VERSION }),
          copiesEnvelope: true,
        },
      ],
      normalizeLoaded: (data) =>
        repairInvalidPreferenceFields(
          healStoredNotices(
            healStoredAudioConfig(
              healStoredAudioGameMode(
                healStoredClockRate(
                  healStoredSenderConfigs(
                    foldStraySenderFlatKeys(
                      healStoredPreferenceBounds(
                        healStoredBrightness(
                          repairCueDomains(
                            healStoredPreviousReleaseFields(seedMissingRequiredPrefs(data)),
                          ),
                        ),
                      ),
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
    if (fromVersion === 8 && toVersion === 9) {
      return migratePrefsV8ToV9(data)
    }
    if (fromVersion === 9 && toVersion === 10) {
      return migratePrefsV9ToV10(data)
    }
    if (fromVersion === 10 && toVersion === 11) {
      return migratePrefsV10ToV11(data)
    }
    if (fromVersion === 11 && toVersion === 12) {
      return migratePrefsV11ToV12(data)
    }
    if (fromVersion === 12 && toVersion === 13) {
      return migratePrefsV12ToV13(data)
    }
    if (fromVersion === 13 && toVersion === 14) {
      return migratePrefsV13ToV14(data)
    }
    return data
  }
}
