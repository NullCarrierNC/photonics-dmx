import {
  ConfigStrobeType,
  FixtureTypes,
  isColourlessFixture,
  isValidDmxChannel,
  type ChannelView,
  type DmxFixture,
  type DmxLight,
  type LightingConfiguration,
} from '../types'

/**
 * Whether an RGB-family fixture has the "Strobe Channel?" option on, with or without a channel
 * number yet. Such a fixture owns per-speed `strobeValues`. Excludes the colour-less dedicated
 * {@link FixtureTypes.STROBE} and {@link FixtureTypes.SINGLE} fixtures.
 */
export function isRgbFamilyWithStrobeChannel(light: DmxFixture): boolean {
  if (isColourlessFixture(light)) {
    return false
  }
  const channels: ChannelView = light.channels
  return typeof channels.strobeChannel === 'number'
}

/**
 * Whether an RGB-family fixture's strobe channel is a DMX address, so its hardware can do the
 * chopping. These are the lights {@link DmxPublisher} latches to a steady colour during a strobe.
 * A channel at 0 or out of range reaches no hardware, so its light flashes from the cue
 * colour like any other.
 */
export function hasHardwareStrobeChannel(light: DmxFixture): boolean {
  if (isColourlessFixture(light)) {
    return false
  }
  const channels: ChannelView = light.channels
  const channel = channels.strobeChannel
  return channel !== undefined && isValidDmxChannel(channel)
}

/** Whether a light is a physical strobe fixture, which is a strobe in its own right. */
function isPhysicalStrobe(light: DmxFixture): boolean {
  return light.fixture === FixtureTypes.STROBE
}

/**
 * Ids of the lights in the rig's dedicated strobe row: the `strobeLights` entries that are not
 * also front or back lights. Strobe Enabled Lights lists its front and back strobes again in
 * `strobeLights`, and those stay in their own rows.
 */
export function strobeRowIds(config: LightingConfiguration): ReadonlySet<string> {
  const rowIds = new Set([...config.frontLights, ...config.backLights].map((light) => light.id))
  return new Set(config.strobeLights.map((light) => light.id).filter((id) => !rowIds.has(id)))
}

/**
 * Whether the editor offers "Use as strobe" on a light: an RGB-family light in a front or back row
 * of a Strobe Enabled Lights rig, which can double as a strobe. Placement makes a strobe-row light
 * a strobe, and a physical strobe is one, so neither reads the flag.
 */
export function offersUseAsStrobe(
  light: DmxFixture,
  strobeType: ConfigStrobeType,
  inStrobeRow: boolean,
): boolean {
  return strobeType === ConfigStrobeType.AllCapable && !isPhysicalStrobe(light) && !inStrobeRow
}

/**
 * Whether a light strobes on strobe cues in a rig of `strobeType`. None strobes nothing.
 * Dedicated Strobe Lights strobes the physical strobes and every light in its strobe row, whatever
 * the type. Strobe Enabled Lights strobes the physical strobes and every RGB-family light marked
 * "Use as strobe".
 */
export function strobesOnStrobeCues(
  light: DmxFixture,
  strobeType: ConfigStrobeType,
  inStrobeRow: boolean,
): boolean {
  if (strobeType === ConfigStrobeType.None) return false
  if (isPhysicalStrobe(light)) return true
  if (strobeType === ConfigStrobeType.Dedicated) return inStrobeRow
  return light.isStrobeEnabled
}

/**
 * Whether a light's own strobe channel chops on strobe cues in a rig of `strobeType`: the light
 * strobes there ({@link strobesOnStrobeCues}) and its strobe channel is a DMX address.
 */
export function chopsOnStrobeCues(
  light: DmxFixture,
  strobeType: ConfigStrobeType,
  inStrobeRow: boolean,
): boolean {
  return strobesOnStrobeCues(light, strobeType, inStrobeRow) && hasHardwareStrobeChannel(light)
}

/**
 * Every rig light once, by id. A light listed in more than one group (Strobe Enabled Lights lists
 * its strobes again in `strobeLights`) takes its last entry, as `DmxLightManager` does.
 */
function rigLightsById(config: LightingConfiguration): DmxLight[] {
  const lights = new Map<string, DmxLight>()
  for (const light of [...config.frontLights, ...config.backLights, ...config.strobeLights]) {
    lights.set(light.id, light)
  }
  return [...lights.values()]
}

/** The rig's strobe group: every light that strobes on strobe cues, from whichever row. */
export function getStrobeLightsInConfig(config: LightingConfiguration): DmxLight[] {
  const rowIds = strobeRowIds(config)
  return rigLightsById(config).filter((light) =>
    strobesOnStrobeCues(light, config.strobeType, rowIds.has(light.id)),
  )
}

/**
 * The placed strobe-group lights whose own strobe channel chops on strobe cues, holding a steady
 * colour while it does.
 */
export function getStrobeChannelLightsInConfig(config: LightingConfiguration): DmxLight[] {
  const rowIds = strobeRowIds(config)
  return rigLightsById(config).filter(
    (light) =>
      light.unplaced !== true && chopsOnStrobeCues(light, config.strobeType, rowIds.has(light.id)),
  )
}
