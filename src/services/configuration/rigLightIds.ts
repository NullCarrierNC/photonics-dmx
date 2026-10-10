/**
 * Each light id belongs to one rig, as the publisher merges the light states of every active rig by
 * light id.
 */
import type { DmxLight, DmxRig } from '../../photonics-dmx/types'

const LIGHT_LISTS = ['frontLights', 'backLights', 'strobeLights'] as const

/** Whether a rig as read from disk holds each of its light lists. */
export function holdsLightLists(rig: DmxRig): boolean {
  return (
    typeof rig?.config === 'object' &&
    rig.config !== null &&
    LIGHT_LISTS.every((list) => Array.isArray(rig.config[list]))
  )
}

/** Every light id a rig holds. One light can sit in its strobe list and in another list. */
function rigLightIds(rig: DmxRig): Set<string> {
  return new Set(LIGHT_LISTS.flatMap((list) => rig.config[list].map((light) => light.id)))
}

/** Throw when `rig` holds a light id one of the `others` holds. */
export function assertOwnLightIds(rig: DmxRig, others: readonly DmxRig[]): void {
  const ids = rigLightIds(rig)
  for (const other of others) {
    const shared = [...rigLightIds(other)].find((id) => ids.has(id))
    if (shared !== undefined) {
      throw new Error(
        `Light id '${shared}' in rig '${rig.name}' is already in rig '${other.name}'. Each rig needs light ids of its own.`,
      )
    }
  }
}

/**
 * Give each light whose id an earlier rig holds a new id, the same in every list of its rig, and
 * name each one through `report`.
 */
export function giveRigsOwnLightIds(
  rigs: readonly DmxRig[],
  report: (message: string) => void,
): DmxRig[] {
  const holders = new Map<string, string>()
  return rigs.map((rig, i) => {
    const renamed = new Map<string, string>()
    for (const id of rigLightIds(rig)) {
      const holder = holders.get(id)
      if (holder === undefined) {
        holders.set(id, rig.name)
        continue
      }
      renamed.set(id, globalThis.crypto.randomUUID())
      report(`rigs[${i}] light id '${id}' is also in rig '${holder}' and has a new id`)
    }
    if (renamed.size === 0) return rig
    const rename = (light: DmxLight): DmxLight => {
      const id = renamed.get(light.id)
      return id === undefined ? light : { ...light, id }
    }
    const config = { ...rig.config }
    for (const list of LIGHT_LISTS) config[list] = rig.config[list].map(rename)
    return { ...rig, config }
  })
}
