import equal from 'fast-deep-equal'
import {
  anchorChannel,
  clampDerivedDmxChannel,
  isCustomFixture,
  DEFAULT_STROBE_CHANNEL_VALUES,
  DMX_CHANNEL_MAX,
  FixtureTypes,
  isValidDmxChannel,
} from '../types'
import { isRgbFamilyWithStrobeChannel } from './strobeChannelRigInspection'
import type {
  ChannelView,
  DmxFixture,
  DmxLight,
  DmxRig,
  DmxRigsConfig,
  ExtraChannel,
  FixtureChannelLayout,
  LightingConfiguration,
  RgbDmxChannels,
  RgbMovingHeadDmxChannels,
  StrobeChannelValues,
} from '../types'

/**
 * Reconciles rig-stored light snapshots with their source fixture templates from MyLights.
 *
 * Rig lights are stored as snapshot copies of the template they were created from, plus per-light
 * state (DMX position, calibration, etc.). When the user edits a template (adds a strobe channel,
 * adds an amber channel, renames), the rig's snapshot doesn't pick up the change automatically.
 * This module owns the reconciliation rules.
 *
 * A rig is an *implementation* of its template: a change to the root template propagates down.
 *
 * **Template-owned** fields are recomputed from the template every time sync runs:
 *  - `fixture`, `label`, `name`
 *  - The entire channel layout. Every channel except `masterDimmer` is derived as
 *    `rigMasterDimmer + (templateChannel - templateMasterDimmer)`, the same offset model
 *    {@link createDmxLightInstance} and LightChannelsConfig use. Re-laying-out channel offsets in
 *    a template therefore propagates to every rig light using it. A template channel at 0 is
 *    not used and stays 0. A template with no master (0) gives its channels no offset, so its rig
 *    lights keep their own master, derive every other channel as 0 and are `unplaced` until it
 *    has one. A rig light with no usable master address derives every channel as 0.
 *  - `extraChannels`: user-added channels beyond the fixture type's map. `type`/`value`/`scale` are
 *    copied verbatim; each `channel` is offset-derived from the template the same way the base
 *    channels are (see {@link deriveExtraChannelsForMaster}).
 *  - `brightnessScaling`: the colour trim. No per-rig override, so the template's value replaces
 *    whatever the snapshot held.
 *  - `unplaced`: set while the template has no master ({@link templatePlacesRigLights}).
 *  - `config` defaults when the rig has none and the template provides them (e.g. fixture-type
 *    change RGB→RGBMH adds moving-head defaults). Existing rig calibration is preserved.
 *
 * **Rig-owned** fields are preserved across template edits:
 *  - `id`, `fixtureId`, `position`, `group`, `universe`, `mount`
 *  - `masterDimmer`: the light's per-rig DMX start address (the one value the rig owns, all
 *    other channels derive from it plus the template offsets)
 *  - `config` overrides: once a moving-head is calibrated per-light, those stick
 *  - `strobeValues`, which a rig light carries only when the user sets them on that light. A light
 *    without them reads its template's at write time ({@link resolveStrobeValues}). A template with
 *    no strobe channel gives its rig lights none.
 *  - `isStrobeEnabled`: a layout-level toggle (LightChannelsConfig's "Use as strobe"),
 *    not a template property after creation
 *
 * Orphaned rig lights (whose `fixtureId` resolves to no template) keep their stored channels and
 * `unplaced` flag while their master is an address, and have every channel at 0 without one.
 */

/**
 * Places a template channel on a rig light addressed at `master`, by its offset from the template's
 * own master. A template channel of 0 is not used and stays 0. Every channel is 0 when either
 * master is not an address (0, or outside 1-512): a template with no master gives its channels no
 * offset, and a light with no master has no place in the universe. A result outside 1-512
 * collapses to 0 through {@link clampDerivedDmxChannel}.
 */
function channelAtOffset(templateMaster: number, master: number): (channel: number) => number {
  const address = clampDerivedDmxChannel(master)
  const placed = address !== 0 && isValidDmxChannel(templateMaster)
  return (channel) =>
    channel === 0 || !placed ? 0 : clampDerivedDmxChannel(address + (channel - templateMaster))
}

/**
 * Whether a template gives its rig lights a place in the universe: its own master is an address,
 * so every other channel has an offset from it. A rig light of a template that does not is
 * `unplaced`, and nothing is written for it.
 */
export function templatePlacesRigLights(template: DmxFixture): boolean {
  return isValidDmxChannel(anchorChannel(template))
}

/**
 * Derives a rig light's `extraChannels` from its template. `type`, `value` and `scale` are
 * template-owned and copied verbatim, and `channel` follows the base channels' offset model
 * ({@link channelAtOffset}). Returns `undefined` for a nullish *or empty* input, never `[]`, so
 * callers can use the set/delete pattern and deep-equality never trips on `[]` vs absent.
 */
export function deriveExtraChannelsForMaster(
  templateExtras: ExtraChannel[] | undefined,
  templateMaster: number,
  master: number,
): ExtraChannel[] | undefined {
  if (!templateExtras?.length) return undefined
  const at = channelAtOffset(templateMaster, master)
  return templateExtras.map((ec) => ({ ...ec, channel: at(ec.channel) }))
}

/**
 * A custom light's channels placed from its template. Its first channel is its address, which the
 * rig owns, so it holds the address whatever the template's first channel is. A light whose
 * template has no channels keeps one dimmer channel to hold it.
 */
function deriveCustomChannels(template: DmxFixture, address: number): ExtraChannel[] | undefined {
  const held = clampDerivedDmxChannel(address)
  const derived = deriveExtraChannelsForMaster(
    template.extraChannels,
    anchorChannel(template),
    address,
  )
  if (derived) return derived.map((extra, i) => (i === 0 ? { ...extra, channel: held } : extra))
  return held === 0 ? undefined : [{ type: 'dimmer', channel: held }]
}

/**
 * A rig light's `extraChannels` placed from its template at `address`, the light's master dimmer
 * or, on a custom light, its first channel ({@link deriveCustomChannels}).
 */
export function deriveRigLightExtraChannels(
  template: DmxFixture,
  address: number,
): ExtraChannel[] | undefined {
  return isCustomFixture(template)
    ? deriveCustomChannels(template, address)
    : deriveExtraChannelsForMaster(template.extraChannels, anchorChannel(template), address)
}

/**
 * Widest offset above the master dimmer that a template occupies, counting base channels and added
 * channels alike. An unused (0) extra occupies nothing, and a template with no master places
 * nothing above it ({@link channelAtOffset}).
 */
export function templateChannelSpan(template: DmxFixture): number {
  const templateChannels = template.channels
  const templateMaster = anchorChannel(template)
  if (!isValidDmxChannel(templateMaster)) return 0
  let span = 0
  for (const [channelName, value] of Object.entries(templateChannels)) {
    if (channelName === 'masterDimmer') continue
    span = Math.max(span, value - templateMaster)
  }
  for (const extra of template.extraChannels ?? []) {
    if (extra.channel === 0) continue
    span = Math.max(span, extra.channel - templateMaster)
  }
  return Math.max(0, span)
}

/**
 * Highest DMX address a fixture actually occupies, across its base channels and its added channels.
 * Unused (0) channels occupy nothing, so a fixture with none returns 0.
 */
export function highestChannelUsed(fixture: DmxFixture): number {
  const channels = fixture.channels
  let highest = 0
  for (const value of Object.values(channels)) highest = Math.max(highest, value)
  for (const extra of fixture.extraChannels ?? []) highest = Math.max(highest, extra.channel)
  return Math.max(0, highest)
}

/**
 * Labels of the channels a template routes that a rig light placed from it has no address for,
 * its offset from the light's master landing outside 1 to 512. A channel the template leaves at 0
 * is one the fixture does not use and is never among them. Empty when either master is not an
 * address, where the light has no place in the universe at all.
 */
export function channelsOutsideUniverse(light: DmxFixture, template: DmxFixture): string[] {
  const lightChannels: ChannelView = light.channels
  const templateChannels: ChannelView = template.channels
  if (!isValidDmxChannel(anchorChannel(light)) || !isValidDmxChannel(anchorChannel(template))) {
    return []
  }
  const outside: string[] = []
  for (const [name, channel] of Object.entries(templateChannels)) {
    if (name !== 'masterDimmer' && channel !== 0 && lightChannels[name] === 0) outside.push(name)
  }
  const lightExtras = light.extraChannels ?? []
  ;(template.extraChannels ?? []).forEach((extra, i) => {
    if (extra.channel !== 0 && lightExtras[i]?.channel === 0) {
      outside.push(`extra channel ${i + 1} (${extra.type})`)
    }
  })
  return outside
}

/**
 * Highest master dimmer that still leaves room for the whole fixture inside the universe.
 *
 * The master dimmer is the one address a rig owns; every other channel derives from it, so this is
 * the value editors bound. Above it the fixture's upper channels fall outside 1 to 512, where the
 * IPC validators reject the rig save citing a channel the user never typed directly.
 */
export function maxMasterDimmerForTemplate(template: DmxFixture): number {
  return Math.max(1, DMX_CHANNEL_MAX - templateChannelSpan(template))
}

/**
 * The template's fixture type with every base channel derived from a master dimmer using the
 * template's own offsets ({@link channelAtOffset}). Results land in the persisted 0/1-512 domain,
 * with an unused template channel at 0, every channel but the master at 0 for a template with
 * no master, and every channel at 0 for a master that is not an address.
 */
export function deriveChannelLayoutForMaster(
  template: DmxFixture,
  master: number,
): FixtureChannelLayout {
  const at = channelAtOffset(anchorChannel(template), master)
  const masterDimmer = clampDerivedDmxChannel(master)
  switch (template.fixture) {
    case FixtureTypes.CUSTOM:
      return { fixture: template.fixture, channels: {} }
    case FixtureTypes.SINGLE:
      return { fixture: template.fixture, channels: { masterDimmer } }
    case FixtureTypes.STROBE:
      return {
        fixture: template.fixture,
        channels: { masterDimmer, strobeChannel: at(template.channels.strobeChannel) },
      }
    case FixtureTypes.RGB: {
      const { red, green, blue, strobeChannel } = template.channels
      const channels: RgbDmxChannels = {
        masterDimmer,
        red: at(red),
        green: at(green),
        blue: at(blue),
      }
      if (strobeChannel !== undefined) channels.strobeChannel = at(strobeChannel)
      return { fixture: template.fixture, channels }
    }
    case FixtureTypes.RGBMH: {
      const { red, green, blue, pan, tilt, strobeChannel } = template.channels
      const channels: RgbMovingHeadDmxChannels = {
        masterDimmer,
        red: at(red),
        green: at(green),
        blue: at(blue),
        pan: at(pan),
        tilt: at(tilt),
      }
      if (strobeChannel !== undefined) channels.strobeChannel = at(strobeChannel)
      return { fixture: template.fixture, channels }
    }
  }
}

/**
 * A rig light whose template is gone. With a master it keeps its stored channels and `unplaced`
 * flag, and with none it has no place in the universe, so every channel, added ones included, is 0.
 */
function syncOrphanedLight(light: DmxLight): { light: DmxLight; changed: boolean } {
  if (isValidDmxChannel(anchorChannel(light))) {
    return { light, changed: false }
  }
  const synced: DmxLight = { ...light, ...deriveChannelLayoutForMaster(light, 0) }
  const extraChannels = deriveExtraChannelsForMaster(light.extraChannels, 0, 0)
  if (extraChannels !== undefined) {
    synced.extraChannels = extraChannels
  }
  return equal(light, synced) ? { light, changed: false } : { light: synced, changed: true }
}

/**
 * The strobe speed values a light writes to its strobe channel: its own when the user set them on
 * the light, else its template's, else {@link DEFAULT_STROBE_CHANNEL_VALUES}.
 */
export function resolveStrobeValues(
  light: Pick<DmxFixture, 'strobeValues'>,
  template: Pick<DmxFixture, 'strobeValues'> | undefined,
): Readonly<StrobeChannelValues> {
  return light.strobeValues ?? template?.strobeValues ?? DEFAULT_STROBE_CHANNEL_VALUES
}

/**
 * Aligns a single rig light to its current template. Returns the input unchanged (same reference,
 * `changed: false`) when the rig already matches the template, or when no template is found and
 * the light has a master ({@link syncOrphanedLight}).
 */
export function syncDmxLightWithTemplate(
  light: DmxLight,
  template: DmxFixture | undefined,
): { light: DmxLight; changed: boolean } {
  if (!template) {
    return syncOrphanedLight(light)
  }

  const rigMaster = anchorChannel(light)

  // Channel layout is template-owned. Every channel except masterDimmer is derived from the
  // template's offset relative to its own master dimmer, applied to this rig light's master
  // dimmer. This makes template channel re-layouts propagate to existing rig lights. There is no
  // UI that persists an independent per-light channel number (LightChannelsConfig only edits
  // masterDimmer and recomputes the rest), so nothing legitimate is lost by always deriving.
  // Results land in the persisted 0/1-512 domain, so a fixture addressed near the top of the
  // universe stays saveable, and an out-of-range channel reads 0 and does not saturate onto one
  // address (see {@link clampDerivedDmxChannel}).
  const layout = deriveChannelLayoutForMaster(template, rigMaster)

  // Strobe speed values belong to an RGB-family fixture with its own strobe channel. A template
  // without one, or a dedicated strobe, gives the rig light none.
  const templateHasStrobeChannel = isRgbFamilyWithStrobeChannel(template)

  const nextStrobeValues = templateHasStrobeChannel ? light.strobeValues : undefined

  // config: existing rig calibration always wins. Adopt template's defaults only when the rig has
  // none (e.g. fixture-type changed from non-MH to MH). If the template no longer has a config
  // (e.g. RGBMH → RGB), drop the rig's stale calibration since it's no longer meaningful.
  let nextConfig = light.config
  if (template.config == null) {
    nextConfig = undefined
  } else if (light.config == null) {
    nextConfig = { ...template.config }
  }

  // extraChannels: template-owned. Re-derive the channel numbers from this rig light's master
  // dimmer every sync, so template edits (add/remove/renumber an extra) propagate to rig snapshots.
  const nextExtraChannels = deriveRigLightExtraChannels(template, rigMaster)

  // brightnessScaling: template-owned outright. It describes the emitters, which every rig using
  // the template shares, so there is no per-light override to preserve.
  const nextBrightnessScaling = template.brightnessScaling
    ? { ...template.brightnessScaling }
    : undefined

  // Build the synced light without explicit `undefined` values for optional fields, so deep
  // equality against the (potentially key-less) input doesn't trip on `{key: undefined}` vs absent.
  const synced: DmxLight = {
    ...light,
    ...layout,
    label: template.label,
    name: template.name,
  }
  if (nextStrobeValues !== undefined) {
    synced.strobeValues = nextStrobeValues
  } else {
    delete synced.strobeValues
  }
  if (nextConfig !== undefined) {
    synced.config = nextConfig
  } else {
    delete synced.config
  }
  if (nextExtraChannels !== undefined) {
    synced.extraChannels = nextExtraChannels
  } else {
    delete synced.extraChannels
  }
  if (nextBrightnessScaling !== undefined) {
    synced.brightnessScaling = nextBrightnessScaling
  } else {
    delete synced.brightnessScaling
  }
  if (templatePlacesRigLights(template)) {
    delete synced.unplaced
  } else {
    synced.unplaced = true
  }

  return equal(light, synced) ? { light, changed: false } : { light: synced, changed: true }
}

/**
 * Runs {@link syncDmxLightWithTemplate} across every light in a {@link LightingConfiguration}'s
 * front/back/strobe arrays. Returns the same config reference when nothing changed.
 */
export function syncLightingConfigurationWithUserLights(
  config: LightingConfiguration,
  userLights: DmxFixture[],
): { config: LightingConfiguration; changed: boolean } {
  const findTemplate = (light: DmxLight): DmxFixture | undefined =>
    userLights.find((t) => t.id === light.fixtureId)

  let changed = false
  const syncList = (lights: DmxLight[]): DmxLight[] => {
    const next = lights.map((light) => {
      const r = syncDmxLightWithTemplate(light, findTemplate(light))
      if (r.changed) {
        changed = true
      }
      return r.light
    })
    return changed ? next : lights
  }

  const front = syncList(config.frontLights)
  const back = syncList(config.backLights)
  const strobe = syncList(config.strobeLights)

  if (!changed) {
    return { config, changed: false }
  }

  return {
    config: {
      ...config,
      frontLights: front,
      backLights: back,
      strobeLights: strobe,
    },
    changed: true,
  }
}

/**
 * Walks every rig in a {@link DmxRigsConfig} and reconciles each rig's lights with the current
 * fixture library. Returns the same config reference when nothing changed.
 */
export function syncRigsConfigWithUserLights(
  rigsConfig: DmxRigsConfig,
  userLights: DmxFixture[],
): { config: DmxRigsConfig; changed: boolean } {
  let changed = false
  const nextRigs: DmxRig[] = rigsConfig.rigs.map((rig) => {
    const r = syncLightingConfigurationWithUserLights(rig.config, userLights)
    if (!r.changed) {
      return rig
    }
    changed = true
    return { ...rig, config: r.config }
  })

  if (!changed) {
    return { config: rigsConfig, changed: false }
  }
  return { config: { ...rigsConfig, rigs: nextRigs }, changed: true }
}
