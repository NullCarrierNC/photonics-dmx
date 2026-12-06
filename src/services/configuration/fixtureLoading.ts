/**
 * `normalizeLoaded` hooks that load every fixture in the lights, layout and rigs files through
 * `fixtureParsing`. Values reset and keys dropped are reported in one message each per file. A
 * fixture of a type this build lacks holds the file in place as a newer build's, and any other
 * fixture that cannot be read fails the load, which sends the file through corrupt-file recovery.
 */
import equal from 'fast-deep-equal'
import { isSavedFixture } from '../../photonics-dmx/types'
import type { DmxFixture, DmxRigsConfig, LightingConfiguration } from '../../photonics-dmx/types'
import {
  loadDmxFixture,
  loadDmxLight,
  parseFixtureList,
  rigLightLoader,
  storedLightIdMint,
  type DmxLightLoader,
  type FixtureFault,
  type FixtureFaultKind,
  type FixtureFaultReport,
} from '../../photonics-dmx/helpers/fixtureParsing'
import { NewerDataError, type ConfigRepairReport } from './configCorruptTypes'
import { giveRigsOwnLightIds, holdsLightLists } from './rigLightIds'
import type { UserLightsConfig } from './startupMigrations'

/**
 * The `schemaVersion` this build stamps on the lights and layout files, and the
 * `fixtureSchemaVersion` it stamps on the rigs file, and the highest it reads in them. A build that
 * adds a fixture type or a fixture field moves it up.
 */
export const FIXTURE_FILES_SCHEMA_VERSION = 3

/** A lights or layout file's data as this build stores it. */
export function stampFixtureFile<T extends object>(data: T): T {
  return { ...data, schemaVersion: FIXTURE_FILES_SCHEMA_VERSION }
}

/** A rigs file's data as this build stores it. The rig migrations set its rigs schema. */
export function stampRigsFixtureSchema(data: DmxRigsConfig): DmxRigsConfig {
  return { ...data, fixtureSchemaVersion: FIXTURE_FILES_SCHEMA_VERSION }
}

/** How many faults a repair report names before it counts the rest. */
const FAULTS_NAMED = 5

function loadList<T>(
  raw: readonly unknown[],
  path: string,
  load: (raw: unknown, path: string, report: FixtureFaultReport) => T | null,
  faults: FixtureFault[],
): T[] {
  const loaded = parseFixtureList(raw, path, load, faults)
  if (!loaded.ok) {
    throw loaded.unknownType ? new NewerDataError(loaded.error) : new Error(loaded.error)
  }
  return loaded.value
}

/** Names up to {@link FAULTS_NAMED} faults of one kind, counting the rest. */
function describeFaults(faults: readonly FixtureFault[], kind: FixtureFaultKind): string | null {
  const messages = faults.filter((fault) => fault.kind === kind).map((fault) => fault.message)
  if (messages.length === 0) return null
  const named = messages.slice(0, FAULTS_NAMED).join(', ')
  const more = messages.length - FAULTS_NAMED
  return more > 0 ? `${named} and ${more} more` : named
}

/**
 * The loaded data, or the stored data itself when loading changed nothing, so nothing is saved.
 * Values reset are reported apart from keys dropped, so a dropped key never hides a reset.
 */
function settle<T>(
  stored: T,
  loaded: T,
  faults: readonly FixtureFault[],
  reportRepair: ConfigRepairReport,
): T {
  for (const kind of ['reset', 'dropped'] as const) {
    const message = describeFaults(faults, kind)
    if (message !== null) reportRepair(message, kind)
  }
  return equal(stored, loaded) ? stored : loaded
}

function loadLightingConfiguration(
  config: LightingConfiguration,
  path: string,
  load: DmxLightLoader,
  faults: FixtureFault[],
): LightingConfiguration {
  const mintFor = storedLightIdMint()
  // A list that is not an array is left for the file's validator to reject.
  const lights = (list: LightingConfiguration['frontLights'], name: string) => {
    const mintId = mintFor(name)
    return Array.isArray(list)
      ? loadList(list, `${path}${name}`, (raw, at, report) => load(raw, at, report, mintId), faults)
      : list
  }
  return {
    ...config,
    frontLights: lights(config.frontLights, 'frontLights'),
    backLights: lights(config.backLights, 'backLights'),
    strobeLights: lights(config.strobeLights, 'strobeLights'),
  }
}

export function loadUserLightsFixtures(
  data: UserLightsConfig,
  reportRepair: ConfigRepairReport,
): UserLightsConfig {
  // A bare array in the file is the template list itself.
  const stored: unknown = data
  const config = Array.isArray(stored) ? { lights: stored } : data
  if (!Array.isArray(config?.lights)) {
    return data
  }
  const faults: FixtureFault[] = []
  // Rig lights reference their template by id, so a template without one gets a new id.
  const lights = loadList(config.lights, 'lights', loadDmxFixture, faults).map((fixture, i) => {
    if (isSavedFixture(fixture)) return fixture
    faults.push({ message: `lights[${i}].id is missing`, kind: 'reset' })
    return { ...fixture, id: globalThis.crypto.randomUUID() }
  })
  return settle(data, { ...config, lights }, faults, reportRepair)
}

export function loadLightingLayoutFixtures(
  data: LightingConfiguration,
  reportRepair: ConfigRepairReport,
): LightingConfiguration {
  if (typeof data !== 'object' || data === null) {
    return data
  }
  const faults: FixtureFault[] = []
  return settle(
    data,
    loadLightingConfiguration(data, '', loadDmxLight, faults),
    faults,
    reportRepair,
  )
}

/**
 * Rig lights take their fixture type from the loaded `templates` they name, as the rig's template
 * sync does after the load. A light whose id an earlier rig holds gets a new id. A file with a rig
 * missing a light list is left for the file's validator to reject.
 */
export function loadDmxRigsFixtures(
  data: DmxRigsConfig,
  templates: readonly DmxFixture[],
  reportRepair: ConfigRepairReport,
): DmxRigsConfig {
  if (!Array.isArray(data?.rigs)) {
    return data
  }
  const faults: FixtureFault[] = []
  const load = rigLightLoader(templates)
  const rigs = data.rigs.map((rig, i) =>
    typeof rig?.config === 'object' && rig.config !== null
      ? {
          ...rig,
          config: loadLightingConfiguration(rig.config, `rigs[${i}].config.`, load, faults),
        }
      : rig,
  )
  const ownIds = rigs.every(holdsLightLists)
    ? giveRigsOwnLightIds(rigs, (message) => faults.push({ message, kind: 'reset' }))
    : rigs
  return settle(data, { ...data, rigs: ownIds }, faults, reportRepair)
}
