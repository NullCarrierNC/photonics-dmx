import { WIRE_SENDER_IDS, type WireSenderId } from '../types/rigs'
import type { AccessoryPreviewValues } from '../../shared/ipcTypes'
import type { AccessoryRow } from './AccessoryOutputState'

/**
 * Writes the accessory rows into a frame, after the lights, so a channel an accessory shares with a
 * light carries the accessory's value. The accessories switch, blackout and the master dimmer are
 * left to the master output: the switch and blackout zero the accessory channels as each frame
 * leaves, and the dimmer scales one only where it is a light's level channel on that output. The
 * preview takes each row on every adapter it routes to, whether or not that adapter runs.
 */
export function writeAccessoryRows(
  rows: readonly AccessoryRow[],
  targetsFor: (outputs: WireSenderId[] | undefined) => readonly WireSenderId[],
  bufferFor: (wireId: WireSenderId) => Record<number, number>,
  preview: AccessoryPreviewValues | null,
): void {
  for (const row of rows) {
    for (const wireId of targetsFor(row.outputs)) bufferFor(wireId)[row.channel] = row.value
    if (preview === null) continue
    for (const wireId of row.outputs ?? WIRE_SENDER_IDS) {
      const adapterValues = (preview[wireId] ??= {})
      adapterValues[row.channel] = row.value
    }
  }
}

/** The accessory channels each wire slot carries. */
export function accessoryChannels(rows: readonly AccessoryRow[], wireId: WireSenderId): number[] {
  return rows
    .filter((row) => row.outputs === undefined || row.outputs.includes(wireId))
    .map((row) => row.channel)
}

/** Identifies the rows by channel and routing, so a value change alone does not rebuild plans. */
export function accessoryLayoutKey(rows: readonly AccessoryRow[]): string {
  return rows.map((row) => `${row.channel}:${row.outputs?.join('+') ?? '*'}`).join(',')
}
