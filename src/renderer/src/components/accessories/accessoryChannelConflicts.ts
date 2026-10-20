import { WIRE_SENDER_IDS, type DmxRig, type WireSenderId } from '../../../../photonics-dmx/types'
import type { DmxAccessory } from '../../../../photonics-dmx/types/accessories'
import { fixturesForChannelOccupancyCheck } from '../lightChannelDisplay'

export type ConflictLevel = 'critical' | 'warning'

/** A channel an accessory shares with a rig light or another accessory on a common output. */
export interface AccessoryConflict {
  channel: number
  level: ConflictLevel
  /** The rig or accessory it shares the channel with. */
  with: string
}

function outputsOf(outputs: readonly WireSenderId[] | undefined): readonly WireSenderId[] {
  return outputs ?? WIRE_SENDER_IDS
}

function shareAnOutput(
  a: readonly WireSenderId[] | undefined,
  b: readonly WireSenderId[] | undefined,
): boolean {
  const bs = outputsOf(b)
  return outputsOf(a).some((id) => bs.includes(id))
}

function channelsOf(accessory: DmxAccessory): number[] {
  return accessory.channels.map(({ channel }) => channel)
}

function rigChannels(rig: DmxRig): Set<number> {
  const channels = new Set<number>()
  for (const light of fixturesForChannelOccupancyCheck(rig.config)) {
    for (const channel of Object.values(light.channels)) {
      if (typeof channel === 'number' && channel > 0) channels.add(channel)
    }
    for (const extra of light.extraChannels ?? []) {
      if (extra.channel > 0) channels.add(extra.channel)
    }
  }
  return channels
}

/**
 * The channels `accessory` shares on a wire output. A light in an active rig or another enabled
 * accessory is critical, since both write the channel every frame. A light in an inactive rig is a
 * warning, for the day that rig is switched on. Ordered by channel, critical first.
 */
export function accessoryChannelConflicts(
  accessory: DmxAccessory,
  rigs: readonly DmxRig[],
  others: readonly DmxAccessory[],
): AccessoryConflict[] {
  const mine = channelsOf(accessory)
  const conflicts: AccessoryConflict[] = []
  for (const rig of rigs) {
    if (!shareAnOutput(accessory.outputs, rig.outputs)) continue
    const used = rigChannels(rig)
    for (const channel of mine) {
      if (used.has(channel)) {
        conflicts.push({ channel, level: rig.active ? 'critical' : 'warning', with: rig.name })
      }
    }
  }
  for (const other of others) {
    if (other.id === accessory.id || !other.enabled) continue
    if (!shareAnOutput(accessory.outputs, other.outputs)) continue
    const used = new Set(channelsOf(other))
    for (const channel of mine) {
      if (used.has(channel)) conflicts.push({ channel, level: 'critical', with: other.name })
    }
  }
  return conflicts.sort(criticalFirst)
}

function criticalFirst(a: AccessoryConflict, b: AccessoryConflict): number {
  return a.level === b.level ? a.channel - b.channel : a.level === 'critical' ? -1 : 1
}

/**
 * The channels `rig` shares with an enabled accessory on a wire output, by the same rule seen from
 * the rig: critical while the rig is active, a warning while it is not. `with` names the accessory.
 */
export function rigAccessoryConflicts(
  rig: DmxRig,
  accessories: readonly DmxAccessory[],
): AccessoryConflict[] {
  return accessories
    .filter((accessory) => accessory.enabled)
    .flatMap((accessory) =>
      accessoryChannelConflicts(accessory, [rig], []).map((conflict) => ({
        ...conflict,
        with: accessory.name,
      })),
    )
    .sort(criticalFirst)
}

/** The worst level among `conflicts`, or null when there are none. */
export function worstConflictLevel(conflicts: readonly AccessoryConflict[]): ConflictLevel | null {
  if (conflicts.length === 0) return null
  return conflicts.some((c) => c.level === 'critical') ? 'critical' : 'warning'
}
