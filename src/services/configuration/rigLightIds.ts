/**
 * Each light id belongs to one light of one rig, as the publisher merges the light states of every
 * active rig by light id. A light's copy in its rig's strobe list shares its id.
 */
import type { DmxLight, DmxRig } from '../../photonics-dmx/types'

const LIGHT_LISTS = ['frontLights', 'backLights', 'strobeLights'] as const

/** The lists inside which a rig holds each light id once: a light sits in front or back. */
const ID_SCOPES = [['frontLights', 'backLights'], ['strobeLights']] as const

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

/** The first light id `rig` holds twice inside one of its id scopes. */
function repeatedLightId(rig: DmxRig): string | undefined {
  for (const scope of ID_SCOPES) {
    const seen = new Set<string>()
    for (const light of scope.flatMap((list) => rig.config[list])) {
      if (seen.has(light.id)) return light.id
      seen.add(light.id)
    }
  }
  return undefined
}

/** Throw when `rig` holds a light id twice, or one of the `others` holds one of its light ids. */
export function assertOwnLightIds(rig: DmxRig, others: readonly DmxRig[]): void {
  const repeated = repeatedLightId(rig)
  if (repeated !== undefined) {
    throw new Error(
      `Light id '${repeated}' is on more than one light in rig '${rig.name}'. Each light needs an id of its own.`,
    )
  }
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

/** `rig` with each later light holding an id already in its id scope given a new id. */
function giveLightsOwnIds(rig: DmxRig, i: number, report: (message: string) => void): DmxRig {
  let config = rig.config
  for (const scope of ID_SCOPES) {
    const seen = new Set<string>()
    for (const list of scope) {
      const lights = config[list].map((light) => {
        if (!seen.has(light.id)) {
          seen.add(light.id)
          return light
        }
        const id = globalThis.crypto.randomUUID()
        seen.add(id)
        report(
          `rigs[${i}] light id '${light.id}' appears more than once in rig '${rig.name}', and the later light has a new id`,
        )
        return { ...light, id }
      })
      if (lights.some((light, n) => light !== config[list][n]))
        config = { ...config, [list]: lights }
    }
  }
  return config === rig.config ? rig : { ...rig, config }
}

/**
 * Give each light whose id an earlier light of its rig holds a new id of its own, then each light
 * whose id an earlier rig holds a new id, the same in every list of its rig, and name each one
 * through `report`.
 */
export function giveRigsOwnLightIds(
  rigs: readonly DmxRig[],
  report: (message: string) => void,
): DmxRig[] {
  const holders = new Map<string, string>()
  return rigs.map((stored, i) => {
    const rig = giveLightsOwnIds(stored, i, report)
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
