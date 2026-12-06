/**
 * DMX addressing primitives: what counts as an assigned channel, and how a derived one is clamped.
 */

/**
 * DMX-related types
 */
export type DmxChannel = {
  universe: number
  channel: number
  value: number // 0-255
}

export type BaseDmxFixture = {
  masterDimmer: number
}

/**
 * Highest addressable channel in a DMX universe. Channel numbers run 1-512, and 0 marks a channel
 * a fixture does not use, which every layer leaves unwritten.
 *
 * Every layer that bounds a channel number - the mixer, the IPC validators, the template and rig
 * editors - reads it from here, so a fixture can be addressed to the same limit wherever it is
 * edited and the wire agrees with what the editor allowed.
 */
export const DMX_CHANNEL_MAX = 512

/** True for an addressable channel number. 0 marks a channel that is not used, and is not one. */
export function isValidDmxChannel(channel: number): boolean {
  return Number.isInteger(channel) && channel >= 1 && channel <= DMX_CHANNEL_MAX
}

/**
 * Normalises an offset-derived channel number to the persisted domain (0, or 1-512).
 *
 * Anything outside the universe collapses to 0, and nothing is written for a channel at 0. The
 * channel writer and the rig editor report a channel its template routes that a light has no
 * address for (`channelsOutsideUniverse`).
 */
export function clampDerivedDmxChannel(channel: number): number {
  if (!Number.isFinite(channel)) return 0
  const rounded = Math.round(channel)
  return isValidDmxChannel(rounded) ? rounded : 0
}
