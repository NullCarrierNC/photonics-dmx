import {
  ConfigStrobeType,
  FixtureTypes,
  isValidDmxChannel,
  type DmxFixture,
  type DmxLight,
  type LightingConfiguration,
} from '../types'

/**
 * Whether an RGB-family fixture has the "Strobe Channel?" option on, with or without a channel
 * number yet. Such a fixture owns per-speed `strobeValues`. Excludes dedicated
 * {@link FixtureTypes.STROBE} fixtures (separate device class).
 */
export function isRgbFamilyWithStrobeChannel(light: DmxFixture): boolean {
  if (light.fixture === FixtureTypes.STROBE) {
    return false
  }
  return typeof light.channels.strobeChannel === 'number'
}

/**
 * Whether an RGB-family fixture's strobe channel is a DMX address, so its hardware can do the
 * chopping. These are the lights {@link DmxPublisher} latches to a steady colour during a strobe.
 * An unassigned (0) or out-of-range channel reaches no hardware, so its light flashes from the cue
 * colour like any other.
 */
export function hasHardwareStrobeChannel(light: DmxFixture): boolean {
  if (light.fixture === FixtureTypes.STROBE) {
    return false
  }
  const channel = light.channels.strobeChannel
  return channel !== undefined && isValidDmxChannel(channel)
}

/** Whether a light is a physical strobe fixture, which is a strobe in its own right. */
function isPhysicalStrobe(light: DmxFixture): boolean {
  return light.fixture === FixtureTypes.STROBE
}

/**
 * Whether the editor offers "Use as strobe" on a light: an RGB-family light, which can double as a
 * strobe, in a Strobe Enabled Lights rig. A physical strobe never reads the flag.
 */
function offersUseAsStrobe(light: DmxFixture, strobeType: ConfigStrobeType): boolean {
  return strobeType === ConfigStrobeType.AllCapable && !isPhysicalStrobe(light)
}

/**
 * Whether a light strobes on strobe cues in a rig of `strobeType`. None strobes nothing,
 * Dedicated Strobe Lights strobes the physical strobes, and Strobe Enabled Lights strobes them
 * and every RGB-family light marked "Use as strobe".
 */
function strobesOnStrobeCues(light: DmxFixture, strobeType: ConfigStrobeType): boolean {
  if (strobeType === ConfigStrobeType.None) return false
  if (isPhysicalStrobe(light)) return true
  return offersUseAsStrobe(light, strobeType) && light.isStrobeEnabled
}

/**
 * Whether a light chops its own hardware strobe channel on strobe cues, holding a steady colour
 * while it does: a light that strobes in its rig and whose strobe channel is a DMX address.
 */
export function chopsOwnStrobeChannel(light: DmxFixture, strobeType: ConfigStrobeType): boolean {
  return strobesOnStrobeCues(light, strobeType) && hasHardwareStrobeChannel(light)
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
  return rigLightsById(config).filter((light) => strobesOnStrobeCues(light, config.strobeType))
}

/**
 * Returns every rig light with a hardware strobe channel. Honours the rig's `strobeType` so
 * dedicated-strobe-array entries aren't double-counted when the rig is in `AllCapable` mode (in
 * which case `strobeLights` is a snapshot, not authoritative).
 */
export function getStrobeChannelLightsInConfig(config: LightingConfiguration): DmxLight[] {
  const out: DmxLight[] = []
  for (const light of config.frontLights) {
    if (hasHardwareStrobeChannel(light)) out.push(light)
  }
  for (const light of config.backLights) {
    if (hasHardwareStrobeChannel(light)) out.push(light)
  }
  if (config.strobeType === ConfigStrobeType.Dedicated) {
    for (const light of config.strobeLights) {
      if (hasHardwareStrobeChannel(light)) out.push(light)
    }
  }
  return out
}
