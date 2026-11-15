/**
 * The fixture template editor's edits to a template's channels and fixture type, each building the
 * channel map of the template's own fixture type.
 */
import {
  DEFAULT_STROBE_CHANNEL_VALUES,
  FixtureTypes,
  LightTypes,
  isColourlessFixture,
  normalizeFixtureConfig,
  type DmxFixture,
  type FixtureChannelLayout,
  type RgbDmxChannels,
  type RgbMovingHeadDmxChannels,
  type StrobeFixture,
} from '../../../photonics-dmx/types'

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
  }
}

/**
 * The template with its "Strobe Channel?" option set. Only the RGB family has the option, since a
 * dedicated strobe always carries its strobe channel and a single channel light has none. Turning
 * it on seeds the strobe speeds.
 */
export function withStrobeChannelOption(fixture: DmxFixture, enabled: boolean): DmxFixture {
  const strobeValues = enabled
    ? fixture.strobeValues ?? { ...DEFAULT_STROBE_CHANNEL_VALUES }
    : undefined
  switch (fixture.fixture) {
    case FixtureTypes.STROBE:
    case FixtureTypes.SINGLE:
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
 * The unassigned channel map of a fixture type's entry in {@link LightTypes}, carrying a strobe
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
 * The template switched to another fixture type, with that type's unassigned channels. A strobe
 * channel and its speeds carry across the RGB family. A dedicated strobe and a single channel light
 * are colour-less, so only dimmer and fixed (mode) channels carry onto one and its brightness trim
 * goes.
 */
export function withFixtureType(fixture: DmxFixture, fixtureType: FixtureTypes): DmxFixture {
  const typeDefaults = LightTypes.find((type) => type.fixture === fixtureType)
  if (!typeDefaults) return fixture
  const toColourless = isColourlessFixture(typeDefaults)
  const carriedStrobe =
    toColourless || isColourlessFixture(fixture) ? undefined : fixture.channels.strobeChannel

  const next: DmxFixture = {
    ...fixture,
    ...defaultLayout(typeDefaults, carriedStrobe),
    config: typeDefaults.config ? normalizeFixtureConfig(typeDefaults.config) : undefined,
    strobeValues:
      carriedStrobe === undefined
        ? undefined
        : fixture.strobeValues ?? { ...DEFAULT_STROBE_CHANNEL_VALUES },
  }

  // An empty extra-channel list is stored as no key at all.
  const extras = toColourless
    ? (fixture.extraChannels ?? []).filter(
        (extra) => extra.type === 'dimmer' || extra.type === 'fixed',
      )
    : fixture.extraChannels ?? []
  if (extras.length > 0) next.extraChannels = extras
  else delete next.extraChannels
  if (toColourless) delete next.brightnessScaling
  return next
}
