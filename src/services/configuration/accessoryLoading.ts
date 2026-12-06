import equal from 'fast-deep-equal'
import {
  ACCESSORIES_SCHEMA_VERSION,
  blackoutKeyTrigger,
  type DmxAccessoriesConfig,
  type DmxAccessory,
} from '../../photonics-dmx/types/accessories'
import { parseDmxAccessory } from '../../photonics-dmx/helpers/accessoryParsing'
import type { ConfigRepairReport } from './configCorruptTypes'
import type { BlackoutShortcutBinding } from '../../shared/blackoutShortcut'

export const DEFAULT_ACCESSORIES: DmxAccessoriesConfig = {
  accessories: [],
  schemaVersion: ACCESSORIES_SCHEMA_VERSION,
}

export function stampAccessoriesFile(data: DmxAccessoriesConfig): DmxAccessoriesConfig {
  return { ...data, schemaVersion: ACCESSORIES_SCHEMA_VERSION }
}

/**
 * Runs on every load of accessories.json. An accessory that fails the parser, or repeats an id, is
 * dropped and reported, and the rest load as the parser builds them. The cue types no accessory
 * fires on are dropped, and reported. One holding a key trigger the blackout key takes loads turned
 * off, and is reported.
 */
export function loadAccessories(
  data: DmxAccessoriesConfig,
  reportRepair: ConfigRepairReport,
  blackout: BlackoutShortcutBinding,
): DmxAccessoriesConfig {
  if (!Array.isArray(data?.accessories)) return data
  const kept: DmxAccessory[] = []
  const ids = new Set<string>()
  let changed = false
  data.accessories.forEach((raw: unknown, i) => {
    const parsed = parseDmxAccessory(raw, `accessories[${i}]`, undefined, (note) =>
      reportRepair(`Dropped cue types no accessory fires on: ${note}`, 'dropped'),
    )
    if (!parsed.ok) {
      reportRepair(`Dropped an accessory that could not be read: ${parsed.error}`, 'removed')
      changed = true
      return
    }
    if (ids.has(parsed.value.id)) {
      reportRepair(`Dropped a second accessory with the id ${parsed.value.id}`, 'removed')
      changed = true
      return
    }
    ids.add(parsed.value.id)
    const taken = parsed.value.enabled ? blackoutKeyTrigger(parsed.value, blackout) : null
    if (taken) {
      reportRepair(
        `Turned off ${parsed.value.name}, whose key ${taken.binding.code} is the blackout key`,
        'failedClosed',
      )
    }
    const accessory = taken ? { ...parsed.value, enabled: false } : parsed.value
    kept.push(accessory)
    if (!equal(raw, accessory)) changed = true
  })
  return changed ? { ...data, accessories: kept } : data
}
