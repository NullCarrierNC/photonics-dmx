import {
  isCustomFixture,
  isValidDmxChannel,
  WIRE_SENDER_IDS,
  type ChannelView,
  type DmxFixture,
  type DmxRig,
  type ExtraChannel,
  type WireSenderId,
} from '../types'
import type { AccessoryPreviewValues, DmxValuesPayload } from '../../shared/ipcTypes'
import { blackoutUniverse } from '../helpers/dmxHelpers'
import { scaleDmxValueByPercent } from '../helpers/brightnessScaling'
import { MASTER_DIMMER_MAX_PERCENT, type MasterOutputState } from './MasterOutputState'
import type { AccessoryRow } from './AccessoryOutputState'
import { accessoryChannels } from './publisherAccessoryOutput'

/**
 * What a fixture's master dimmer address is to it.
 * - `own`: a DMX address no other channel of the fixture shares, or the strobe channel alone
 *   shares. The address reads as the fixture's dimmer, and carries the strobe value when the
 *   strobe channel is there too.
 * - `shared`: a DMX address a colour channel, pan, tilt or an added channel of the fixture also
 *   carries, a pinned `fixed` one included, with or without the strobe channel. The fixture has no
 *   dimmer of its own and shows its colour channels as they stand. An added `dimmer` channel
 *   carries the master dimmer's value, so one on the master address leaves it `own`.
 * - `invalid`: absent or outside DMX 1 to 512, a configuration fault the channel writer reports.
 * - `none`: a custom fixture, which has no master dimmer. Its added dimmer channels that have
 *   their address to themselves are its dimmers.
 */
export type MasterDimmerKind = 'own' | 'shared' | 'invalid' | 'none'

export function masterDimmerKind(fixture: DmxFixture): MasterDimmerKind {
  if (isCustomFixture(fixture)) return 'none'
  const channels: ChannelView = fixture.channels
  const dimmer = channels.masterDimmer
  if (dimmer === undefined || !isValidDmxChannel(dimmer)) return 'invalid'
  for (const [name, channel] of Object.entries(channels)) {
    if (name !== 'masterDimmer' && name !== 'strobeChannel' && channel === dimmer) return 'shared'
  }
  return (fixture.extraChannels ?? []).some(
    (extra) => extra.type !== 'dimmer' && extra.channel === dimmer,
  )
    ? 'shared'
    : 'own'
}

/**
 * Whether the channel writer scales a fixture's colour by its intensity, the fixture having no
 * dimmer of its own to carry it: one whose master address is shared, or a custom fixture with no
 * dimmer channel that carries its intensity ({@link intensityDimmerRows}).
 */
export function foldsIntensityIntoColour(fixture: DmxFixture): boolean {
  const kind = masterDimmerKind(fixture)
  return kind === 'shared' || (kind === 'none' && intensityChannels(fixture).length === 0)
}

/**
 * The added dimmer channels of a fixture that carry its intensity, each in use at a DMX address.
 * None on a fixture whose master address is shared. On a custom light, only the ones whose
 * address no other channel of the light in use holds: a dimmer channel on a colour, `fixed` or
 * `strobe` channel's address is part of a light with no dimmer there, and that channel keeps the
 * address.
 */
export function intensityDimmerRows(fixture: DmxFixture): ExtraChannel[] {
  const extras = fixture.extraChannels ?? []
  const inUse = (extra: ExtraChannel): boolean =>
    extra.type === 'dimmer' && isValidDmxChannel(extra.channel)
  if (isCustomFixture(fixture)) {
    const held = new Set<number>()
    for (const extra of extras) {
      if (extra.type !== 'dimmer' && extra.channel !== 0) held.add(extra.channel)
    }
    return extras.filter((extra) => inUse(extra) && !held.has(extra.channel))
  }
  return masterDimmerKind(fixture) === 'shared' ? [] : extras.filter(inUse)
}

/**
 * Whether the master address carries the fixture's intensity to the wire: an own address that is
 * not also the strobe channel, whose value the channel writer puts there after the intensity.
 */
function masterCarriesIntensity(fixture: DmxFixture): boolean {
  const channels: ChannelView = fixture.channels
  return masterDimmerKind(fixture) === 'own' && channels.masterDimmer !== channels.strobeChannel
}

/**
 * The addresses that carry the fixture's intensity to the wire: the master address when it does,
 * and each added dimmer channel that carries it ({@link intensityDimmerRows}). The channel writer
 * holds the other added dimmer channels open at full. None for a fixture that shows its colour
 * with no dimmer behind it.
 */
export function intensityChannels(fixture: DmxFixture): number[] {
  const carrying: number[] = []
  const channels: ChannelView = fixture.channels
  const master = channels.masterDimmer
  if (master !== undefined && masterCarriesIntensity(fixture)) carrying.push(master)
  for (const extra of intensityDimmerRows(fixture)) carrying.push(extra.channel)
  return carrying
}

/**
 * The channels of a frame the master output acts on. A fixture emits colour times dimmer, so the
 * level scales the addresses that carry its intensity, or its colour when none does, and light
 * follows the fader. Pan, tilt, the strobe channel and pinned `fixed` channels are not in the set,
 * so the fader leaves aim, rate and fixture mode untouched. Neither is the open dimmer channel of
 * a fixture whose colour the level scales, so that fixture is dimmed once. Blackout is no channel
 * set: it zeroes the whole frame.
 */
export interface MasterChannelPlan {
  readonly level: ReadonlySet<number>
  /** The accessory channels, which the accessories switch zeroes. */
  readonly accessories: ReadonlySet<number>
  /** The level applies to no channel and blackout zeroes all 512, for the console. */
  readonly wholeUniverse: boolean
}

/** The console's frames: a raw takeover the level leaves alone and blackout darkens entirely. */
export const CONSOLE_CHANNEL_PLAN: MasterChannelPlan = {
  level: new Set(),
  accessories: new Set(),
  wholeUniverse: true,
}

const COLOUR_CHANNELS = ['red', 'green', 'blue'] as const

/** The plan for a frame of these fixtures. A channel two of them share scales if either's does. */
export function buildMasterChannelPlan(fixtures: Iterable<DmxFixture>): MasterChannelPlan {
  const level = new Set<number>()
  for (const fixture of fixtures) {
    const channels: ChannelView = fixture.channels
    const dimmers = intensityChannels(fixture)
    const scaled =
      dimmers.length > 0
        ? dimmers
        : [
            ...COLOUR_CHANNELS.map((name) => channels[name]),
            ...(fixture.extraChannels ?? [])
              .filter((e) => e.type !== 'fixed' && e.type !== 'dimmer' && e.type !== 'strobe')
              .map((e) => e.channel),
          ]
    for (const channel of scaled) {
      if (channel !== undefined && isValidDmxChannel(channel)) level.add(channel)
    }
  }
  return { level, accessories: new Set(), wholeUniverse: false }
}

const CONSOLE_BLACKOUT = blackoutUniverse()

/**
 * `plan` with the accessory channels on a wire. A channel a light on the same wire scales stays in
 * `level`, so an accessory there follows the master dimmer.
 */
function withAccessoryChannels(plan: MasterChannelPlan, channels: number[]): MasterChannelPlan {
  if (channels.length === 0) return plan
  return { ...plan, accessories: new Set(channels) }
}

type MasterControls = Pick<
  MasterOutputState,
  'getOutputPercent' | 'isBlackoutActive' | 'isAccessoriesOutputEnabled'
>

/**
 * A frame as the master output leaves it. Returns `buffer` itself when the controls change
 * nothing, and a new object otherwise. Under blackout every channel is 0.
 */
export function applyMasterToFrame(
  buffer: Record<number, number>,
  plan: MasterChannelPlan,
  master: MasterControls,
): Record<number, number> {
  if (master.isBlackoutActive()) {
    if (plan.wholeUniverse) return CONSOLE_BLACKOUT
    const dark: Record<number, number> = {}
    for (const channel of Object.keys(buffer)) dark[Number(channel)] = 0
    return dark
  }
  const percent = master.getOutputPercent()
  const accessoriesOff = !master.isAccessoriesOutputEnabled() && plan.accessories.size > 0
  const levelled = percent !== MASTER_DIMMER_MAX_PERCENT && plan.level.size > 0
  if (!accessoriesOff && !levelled) return buffer

  const out = { ...buffer }
  if (levelled) {
    for (const channel of plan.level) {
      const value = out[channel]
      if (value !== undefined) out[channel] = scaleDmxValueByPercent(value, percent)
    }
  }
  if (accessoriesOff) {
    for (const channel of plan.accessories) {
      if (out[channel] !== undefined) out[channel] = 0
    }
  }
  return out
}

/** The plan of a rig that has none yet: the level touches nothing in its frame. */
const UNPLANNED: MasterChannelPlan = {
  level: new Set(),
  accessories: new Set(),
  wholeUniverse: false,
}

/** A published rig, as far as its plans need it. */
interface PlannedRig {
  rig: Pick<DmxRig, 'outputs'>
  manager: { getAllDmxLights(): ReadonlyMap<string, DmxFixture> }
}

/** The plans for a publisher's rigs and wire slots, rebuilt when its rigs change. */
export class MasterOutputPlans {
  private rigs: Array<[string, PlannedRig]> = []
  private readonly rigPlans = new Map<string, MasterChannelPlan>()
  private readonly slotPlans = new Map<WireSenderId, MasterChannelPlan>()
  private accessoryRows: readonly AccessoryRow[] = []

  constructor(private readonly master: MasterControls) {}

  public setRigs(rigs: ReadonlyMap<string, PlannedRig>): void {
    this.rigs = [...rigs]
    this.rigPlans.clear()
    for (const [rigId, { manager }] of this.rigs) {
      this.rigPlans.set(rigId, buildMasterChannelPlan(manager.getAllDmxLights().values()))
    }
    this.slotPlans.clear()
  }

  /** Takes the accessory rows whose channels or routing changed. */
  public setAccessoryRows(rows: readonly AccessoryRow[]): void {
    this.accessoryRows = rows
    this.slotPlans.clear()
  }

  /** The plan for a wire slot's frame, over the rigs and accessories routed to it. */
  public slot(wireId: WireSenderId): MasterChannelPlan {
    let plan = this.slotPlans.get(wireId)
    if (plan === undefined) {
      const fixtures = this.rigs
        .filter(([, { rig }]) => rig.outputs === undefined || rig.outputs.includes(wireId))
        .flatMap(([, { manager }]) => [...manager.getAllDmxLights().values()])
      plan = withAccessoryChannels(
        buildMasterChannelPlan(fixtures),
        accessoryChannels(this.accessoryRows, wireId),
      )
      this.slotPlans.set(wireId, plan)
    }
    return plan
  }

  /** A preview payload as the master output leaves it, which the preview shows at once. */
  public preview(payload: DmxValuesPayload): DmxValuesPayload {
    if (payload.kind === 'manual') {
      return {
        kind: 'manual',
        buffer: applyMasterToFrame(payload.buffer, CONSOLE_CHANNEL_PLAN, this.master),
      }
    }
    const rigBuffers: Record<string, Record<number, number>> = {}
    for (const [rigId, buffer] of Object.entries(payload.rigBuffers)) {
      const plan = this.rigPlans.get(rigId) ?? UNPLANNED
      rigBuffers[rigId] = applyMasterToFrame(buffer, plan, this.master)
    }
    if (payload.accessories === undefined) return { kind: 'rigs', rigBuffers }
    // Each adapter's accessory values leave as that adapter's wire slot does.
    const accessories: AccessoryPreviewValues = {}
    for (const wireId of WIRE_SENDER_IDS) {
      const buffer = payload.accessories[wireId]
      if (buffer) accessories[wireId] = applyMasterToFrame(buffer, this.slot(wireId), this.master)
    }
    return { kind: 'rigs', rigBuffers, accessories }
  }
}
