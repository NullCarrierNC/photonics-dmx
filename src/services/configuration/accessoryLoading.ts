import equal from 'fast-deep-equal'
import {
  ACCESSORIES_SCHEMA_VERSION,
  type DmxAccessoriesConfig,
  type DmxAccessory,
} from '../../photonics-dmx/types/accessories'
import { parseDmxAccessory } from '../../photonics-dmx/helpers/accessoryParsing'
import type { ConfigRepairReport } from './configCorruptTypes'

export const DEFAULT_ACCESSORIES: DmxAccessoriesConfig = {
  accessories: [],
  schemaVersion: ACCESSORIES_SCHEMA_VERSION,
}

export function stampAccessoriesFile(data: DmxAccessoriesConfig): DmxAccessoriesConfig {
  return { ...data, schemaVersion: ACCESSORIES_SCHEMA_VERSION }
}

/**
 * Runs on every load of accessories.json. An accessory that fails the parser, or repeats an id, is
 * dropped and reported, and the rest load as the parser builds them.
 */
export function loadAccessories(
  data: DmxAccessoriesConfig,
  reportRepair: ConfigRepairReport,
): DmxAccessoriesConfig {
  if (!Array.isArray(data?.accessories)) return data
  const kept: DmxAccessory[] = []
  const ids = new Set<string>()
  let changed = false
  data.accessories.forEach((raw: unknown, i) => {
    const parsed = parseDmxAccessory(raw, `accessories[${i}]`)
    if (!parsed.ok) {
      reportRepair(`Dropped an accessory that could not be read: ${parsed.error}`, 'dropped')
      changed = true
      return
    }
    if (ids.has(parsed.value.id)) {
      reportRepair(`Dropped a second accessory with the id ${parsed.value.id}`, 'dropped')
      changed = true
      return
    }
    ids.add(parsed.value.id)
    kept.push(parsed.value)
    if (!equal(raw, parsed.value)) changed = true
  })
  return changed ? { ...data, accessories: kept } : data
}
