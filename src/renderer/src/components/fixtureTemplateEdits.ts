/**
 * The fixture template editor's edits to a template's channels and fixture type, each building the
 * channel map of the template's own fixture type.
 */
import {
  DEFAULT_STROBE_CHANNEL_VALUES,
  FixtureTypes,
  LightTypes,
  isColourlessFixture,
  isCustomFixture,
  isValidDmxChannel,
  normalizeFixtureConfig,
  type ChannelView,
  type DmxFixture,
  type ExtraChannel,
  type ExtraChannelType,
  type FixtureChannelLayout,
  type RgbDmxChannels,
  type RgbMovingHeadDmxChannels,
  type StrobeFixture,
} from '../../../photonics-dmx/types'
import { masterDimmerKind } from '../../../photonics-dmx/controllers/masterOutputChannels'

/**
 * The RGB channel map with one of its own channels set. A name it does not have, including a
 * strobe channel the map does not carry, leaves it as it is.
 */
function withRgbChannel(channels: RgbDmxChannels, name: string, value: number): RgbDmxChannels {
  switch (name) {
    case 'masterDimmer':
      return { ...channels, masterDimmer: value }
    case 'red':
      return { ...channels, red: value }
    case 'green':
      return { ...channels, green: value }
    case 'blue':
      return { ...channels, blue: value }
    case 'strobeChannel':
      return channels.strobeChannel === undefined ? channels : { ...channels, strobeChannel: value }
    default:
      return channels
  }
}

/** {@link withRgbChannel} for a moving head, which adds pan and tilt. */
function withMovingHeadChannel(
  channels: RgbMovingHeadDmxChannels,
  name: string,
  value: number,
): RgbMovingHeadDmxChannels {
  switch (name) {
    case 'pan':
      return { ...channels, pan: value }
    case 'tilt':
      return { ...channels, tilt: value }
    default:
      return { ...channels, ...withRgbChannel(channels, name, value) }
  }
}

/** The dedicated strobe's channel map with one of its own channels set. */
function withStrobeChannel(
  channels: StrobeFixture['channels'],
  name: string,
  value: number,
): StrobeFixture['channels'] {
  switch (name) {
    case 'masterDimmer':
      return { ...channels, masterDimmer: value }
    case 'strobeChannel':
      return { ...channels, strobeChannel: value }
    default:
      return channels
  }
}

/** The template with one of its channels set to a new DMX channel number. */
export function withChannelNumber(fixture: DmxFixture, name: string, value: number): DmxFixture {
  switch (fixture.fixture) {
    case FixtureTypes.RGB:
      return { ...fixture, channels: withRgbChannel(fixture.channels, name, value) }
    case FixtureTypes.RGBMH:
      return { ...fixture, channels: withMovingHeadChannel(fixture.channels, name, value) }
    case FixtureTypes.STROBE:
      return { ...fixture, channels: withStrobeChannel(fixture.channels, name, value) }
    case FixtureTypes.SINGLE:
      return name === 'masterDimmer' ? { ...fixture, channels: { masterDimmer: value } } : fixture
    case FixtureTypes.CUSTOM:
      return fixture
  }
}

/**
 * The template with its "Strobe Channel?" option set. Only the RGB family has the option, since a
 * dedicated strobe always carries its strobe channel and a single channel light and a custom light
 * have none. Turning it on seeds the strobe speeds.
 */
export function withStrobeChannelOption(fixture: DmxFixture, enabled: boolean): DmxFixture {
  const strobeValues = enabled
    ? fixture.strobeValues ?? { ...DEFAULT_STROBE_CHANNEL_VALUES }
    : undefined
  switch (fixture.fixture) {
    case FixtureTypes.STROBE:
    case FixtureTypes.SINGLE:
    case FixtureTypes.CUSTOM:
      return fixture
    case FixtureTypes.RGB: {
      const { strobeChannel, ...channels } = fixture.channels
      return enabled
        ? { ...fixture, channels: { ...channels, strobeChannel: strobeChannel ?? 0 }, strobeValues }
        : { ...fixture, channels, strobeValues }
    }
    case FixtureTypes.RGBMH: {
      const { strobeChannel, ...channels } = fixture.channels
      return enabled
        ? { ...fixture, channels: { ...channels, strobeChannel: strobeChannel ?? 0 }, strobeValues }
        : { ...fixture, channels, strobeValues }
    }
  }
}

/**
 * The channel map of a fixture type's entry in {@link LightTypes}, all at 0, carrying a strobe
 * channel number onto an RGB-family type. A dedicated strobe keeps its default strobe channel.
 */
function defaultLayout(
  typeDefaults: DmxFixture,
  strobeChannel: number | undefined,
): FixtureChannelLayout {
  switch (typeDefaults.fixture) {
    case FixtureTypes.STROBE:
      return { fixture: typeDefaults.fixture, channels: { ...typeDefaults.channels } }
    case FixtureTypes.SINGLE:
      return { fixture: typeDefaults.fixture, channels: { ...typeDefaults.channels } }
    case FixtureTypes.CUSTOM:
      return { fixture: typeDefaults.fixture, channels: {} }
    case FixtureTypes.RGB:
      return {
        fixture: typeDefaults.fixture,
        channels:
          strobeChannel === undefined
            ? { ...typeDefaults.channels }
            : { ...typeDefaults.channels, strobeChannel },
      }
    case FixtureTypes.RGBMH:
      return {
        fixture: typeDefaults.fixture,
        channels:
          strobeChannel === undefined
            ? { ...typeDefaults.channels }
            : { ...typeDefaults.channels, strobeChannel },
      }
  }
}

/**
 * The template as a custom light. Its colour and strobe speed channels in use become added
 * channels ahead of the ones it has, and its master address leads, so lights placed from it keep
 * their address. A master dimmer of its own leads as a dimmer channel. A master address that a
 * carried channel holds is no dimmer, so that channel leads instead, and one that no carried
 * channel holds stays a dimmer channel. A colour's brightness trim goes with its channel, and the
 * strobe speeds with the strobe speed channel.
 */
function asCustomFixture(fixture: DmxFixture): DmxFixture {
  if (isCustomFixture(fixture)) return fixture
  const channels: ChannelView = fixture.channels
  const rows: ExtraChannel[] = []
  const add = (type: ExtraChannelType, channel: number | undefined, scale?: number): void => {
    if (channel === undefined || channel === 0) return
    rows.push(scale === undefined ? { type, channel } : { type, channel, scale })
  }
  add('red', channels.red, fixture.brightnessScaling?.red)
  add('green', channels.green, fixture.brightnessScaling?.green)
  add('blue', channels.blue, fixture.brightnessScaling?.blue)
  add('strobe', channels.strobeChannel)

  const master = channels.masterDimmer
  const carried = [...rows, ...(fixture.extraChannels ?? [])]
  const ownDimmer = masterDimmerKind(fixture) === 'own' && master !== channels.strobeChannel
  const holder =
    ownDimmer || master === undefined || !isValidDmxChannel(master)
      ? -1
      : carried.findIndex((row) => row.channel === master)
  const lead: ExtraChannel[] = holder === -1 ? [] : carried.splice(holder, 1)
  if (lead.length === 0 && master !== undefined && master !== 0) {
    lead.push({ type: 'dimmer', channel: master })
  }
  const extras = [...lead, ...carried]

  const next: DmxFixture = {
    ...fixture,
    fixture: FixtureTypes.CUSTOM,
    channels: {},
    config: undefined,
    strobeValues: rows.some((row) => row.type === 'strobe') ? fixture.strobeValues : undefined,
  }
  if (extras.length > 0) next.extraChannels = extras
  else delete next.extraChannels
  delete next.brightnessScaling
  return next
}

/**
 * The template switched to another fixture type, with that type's channels at 0. A strobe
 * channel and its speeds carry across the RGB family. A dedicated strobe and a single channel light
 * are colour-less, so only dimmer and fixed (mode) channels carry onto one and its brightness trim
 * goes. A custom light takes the template's channels as added ones ({@link asCustomFixture}).
 */
export function withFixtureType(fixture: DmxFixture, fixtureType: FixtureTypes): DmxFixture {
  const typeDefaults = LightTypes.find((type) => type.fixture === fixtureType)
  if (!typeDefaults) return fixture
  if (isCustomFixture(typeDefaults)) return asCustomFixture(fixture)
  const toColourless = isColourlessFixture(typeDefaults)
  const carriedStrobe =
    toColourless || isColourlessFixture(fixture) || isCustomFixture(fixture)
      ? undefined
      : fixture.channels.strobeChannel

  const next: DmxFixture = {
    ...fixture,
    ...defaultLayout(typeDefaults, carriedStrobe),
    config: typeDefaults.config ? normalizeFixtureConfig(typeDefaults.config) : undefined,
    strobeValues:
      carriedStrobe === undefined
        ? undefined
        : fixture.strobeValues ?? { ...DEFAULT_STROBE_CHANNEL_VALUES },
  }

  // An empty extra-channel list is stored as no key at all. A strobe speed channel is an added
  // channel on a custom light alone.
  const extras = (fixture.extraChannels ?? []).filter((extra) =>
    toColourless ? extra.type === 'dimmer' || extra.type === 'fixed' : extra.type !== 'strobe',
  )
  if (extras.length > 0) next.extraChannels = extras
  else delete next.extraChannels
  if (toColourless) delete next.brightnessScaling
  return next
}
