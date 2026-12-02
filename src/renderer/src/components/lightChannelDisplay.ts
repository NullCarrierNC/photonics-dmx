import {
  ConfigStrobeType,
  type ChannelView,
  type DmxFixture,
  type ExtraChannelType,
  type LightingConfiguration,
  type StrobeChannelValues,
} from '../../../photonics-dmx/types'

/**
 * Shared display helpers for a fixture's channel list: the base (fixture type) channels plus any
 * user-added `extraChannels`. DmxChannels, LightChannelsPreview and LightChannelsConfig all sort
 * and label channels from here, so a fixture reads the same way on every screen it appears on.
 */

/** The strobe channel value an RGB+S fixture takes for each strobe cue speed, slowest first. */
export const STROBE_VALUE_FIELDS: ReadonlyArray<{ key: keyof StrobeChannelValues; label: string }> =
  [
    { key: 'slow', label: 'Strobe Slow' },
    { key: 'medium', label: 'Strobe Medium' },
    { key: 'fast', label: 'Strobe Fast' },
    { key: 'fastest', label: 'Strobe Fastest' },
  ]

/**
 * Canonical display order for the fixture type's channels. Unknown keys sort after,
 * alphabetically.
 */
export const BASE_CHANNEL_ORDER = [
  'masterDimmer',
  'red',
  'green',
  'blue',
  'white',
  'strobeChannel',
  'pan',
  'tilt',
] as const

/** Sorts `Object.entries(channels)` by {@link BASE_CHANNEL_ORDER}; unknown keys go last, A→Z. */
export function sortBaseChannelEntries<T>(entries: Array<[string, T]>): Array<[string, T]> {
  return [...entries].sort(([a], [b]) => {
    const ia = BASE_CHANNEL_ORDER.indexOf(a as (typeof BASE_CHANNEL_ORDER)[number])
    const ib = BASE_CHANNEL_ORDER.indexOf(b as (typeof BASE_CHANNEL_ORDER)[number])
    if (ia !== -1 && ib !== -1) return ia - ib
    if (ia !== -1) return -1
    if (ib !== -1) return 1
    return a.localeCompare(b)
  })
}

/** What a channel at 0 reads as: one the fixture does not use, which nothing is written for. */
export const UNUSED_CHANNEL_LABEL = 'Not used'

/** The muted text {@link UNUSED_CHANNEL_LABEL} is shown in. */
export const UNUSED_CHANNEL_HINT_CLASS = 'text-xs italic text-gray-500 dark:text-gray-400'

/** A channel number as a channel list shows it, with {@link UNUSED_CHANNEL_LABEL} for 0. */
export function channelNumberText(channel: number): string {
  return channel === 0 ? UNUSED_CHANNEL_LABEL : String(channel)
}

/** User-facing labels for each extra-channel type, the single source for these strings. */
export const EXTRA_CHANNEL_TYPE_LABELS: Record<ExtraChannelType, string> = {
  red: 'Red',
  green: 'Green',
  blue: 'Blue',
  white: 'White',
  amber: 'Amber',
  orange: 'Orange',
  uv: 'UV',
  lime: 'Lime',
  dimmer: 'Dimmer',
  fixed: 'Fixed value',
  strobe: 'Strobe Speed',
}

/** The base channel key names that share a type with an extra channel (for numbering). */
const BASE_COLOR_KEYS = new Set<ExtraChannelType>(['red', 'green', 'blue', 'white'])

function baseChannelCountForType(fixture: DmxFixture, type: ExtraChannelType): number {
  if (!BASE_COLOR_KEYS.has(type)) return 0
  return Object.prototype.hasOwnProperty.call(fixture.channels, type) ? 1 : 0
}

/**
 * Numbered display label for `fixture.extraChannels[index]`, e.g. "Red 2". Counting includes the
 * fixture type's base channel of that type (so a red added to an RGB fixture is "Red 2"), and rows
 * of a type that has no base channel start at 1 ("Amber", then "Amber 2"). The numeric suffix is
 * omitted when there is only one channel of that type across base + extras.
 */
export function extraChannelDisplayLabel(fixture: DmxFixture, index: number): string {
  const extras = fixture.extraChannels ?? []
  const entry = extras[index]
  if (!entry) return ''
  const label = EXTRA_CHANNEL_TYPE_LABELS[entry.type]
  const base = baseChannelCountForType(fixture, entry.type)

  let ordinalAmongExtras = 0
  extras.forEach((ec, i) => {
    if (ec.type !== entry.type) return
    if (i <= index) ordinalAmongExtras += 1
  })

  // Number = base channels of this type + position among same-type extras. The suffix is omitted
  // only for the very first channel of a type that has no base channel (a lone amber is "Amber",
  // a second is "Amber 2"; a red added to RGB is "Red 2" since the base red is #1).
  const number = base + ordinalAmongExtras
  return number === 1 ? label : `${label} ${number}`
}

/** Numbers that appear more than once in `channels`, ascending, with 0 (not used) ignored. */
function repeatedChannelNumbers(channels: Iterable<number>): number[] {
  const counts = new Map<number, number>()
  for (const n of channels) {
    if (typeof n === 'number' && n > 0) counts.set(n, (counts.get(n) ?? 0) + 1)
  }
  return [...counts.entries()]
    .filter(([, c]) => c > 1)
    .map(([n]) => n)
    .sort((a, b) => a - b)
}

/** Every DMX address a fixture's base and added channels carry, 0 (not used) included. */
function fixtureChannelNumbers(fixture: DmxFixture): number[] {
  return [
    ...Object.values(fixture.channels),
    ...(fixture.extraChannels ?? []).map((ec) => ec.channel),
  ]
}

/**
 * DMX channel numbers ( >0 ) assigned more than once across the base channels and extra channels,
 * ascending. Powers a non-blocking "assigned more than once" warning, and 0 (not used) is
 * ignored.
 *
 * The master dimmer's address may also carry the strobe channel, added dimmer channels and one
 * other channel, which then holds it for a fixture with no dimmer of its own
 * (`masterDimmerKind`). None of those count against the master, so the address is reported only
 * when two of the other channels sit on it.
 */
export function findDuplicateChannelNumbers(fixture: DmxFixture): number[] {
  const channels: ChannelView = fixture.channels
  const master = channels.masterDimmer ?? 0
  const counted: number[] = []
  for (const [name, channel] of Object.entries(fixture.channels)) {
    if (name === 'masterDimmer') continue
    if (name === 'strobeChannel' && channel === master) continue
    counted.push(channel)
  }
  for (const ec of fixture.extraChannels ?? []) {
    if (ec.type === 'dimmer' && ec.channel === master) continue
    counted.push(ec.channel)
  }
  return repeatedChannelNumbers(counted)
}

/**
 * DMX addresses carried by more than one light across `fixtures`, counting base and added channels
 * on every one. Whichever the publisher writes last wins, so a light on a shared address displays a
 * value that is not its own. Each light counts an address once, so channels of one light on one
 * address, such as the master of a fixture with no dimmer of its own, are not a share.
 *
 * Pass one rig's lights: the publisher builds a channel buffer per rig, so lights within a rig share
 * one address space no matter what `universe` each names, and lights in different rigs cannot
 * collide at all.
 */
export function findSharedChannelNumbers(fixtures: DmxFixture[]): number[] {
  return repeatedChannelNumbers(
    fixtures.flatMap((fixture) => [...new Set(fixtureChannelNumbers(fixture))]),
  )
}

/**
 * Authoritative fixture set for per-rig channel occupancy checks. Front and back lights always
 * count; dedicated strobe rows count only in `Dedicated` mode because `strobeLights` is a
 * non-authoritative snapshot in `AllCapable` mode.
 */
export function fixturesForChannelOccupancyCheck(
  config: Pick<LightingConfiguration, 'frontLights' | 'backLights' | 'strobeLights' | 'strobeType'>,
): DmxFixture[] {
  const front = config.frontLights ?? []
  const back = config.backLights ?? []
  const strobe = config.strobeType === ConfigStrobeType.Dedicated ? config.strobeLights ?? [] : []
  return [...front, ...back, ...strobe]
}

/** Shared DMX addresses within one rig's authoritative fixture set. */
export function findSharedChannelNumbersInConfig(
  config: Pick<LightingConfiguration, 'frontLights' | 'backLights' | 'strobeLights' | 'strobeType'>,
): number[] {
  return findSharedChannelNumbers(fixturesForChannelOccupancyCheck(config))
}
