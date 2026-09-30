import { isValidDmxChannel, type ChannelView, type DmxFixture } from '../types'

/**
 * Whether a fixture's master dimmer channel dims it: an address that no other channel of the
 * fixture shares. A master address shared with a colour channel carries that colour as well, so
 * the fixture has no dimmer of its own and the master output has to reach it through its colour.
 */
export function hasDimmerChannel(fixture: DmxFixture): boolean {
  const channels: ChannelView = fixture.channels
  const dimmer = channels.masterDimmer
  if (dimmer === undefined || !isValidDmxChannel(dimmer)) return false
  for (const [name, channel] of Object.entries(channels)) {
    if (name !== 'masterDimmer' && channel === dimmer) return false
  }
  return !(fixture.extraChannels ?? []).some((extra) => extra.channel === dimmer)
}
