import {
  isValidDmxChannel,
  type ChannelView,
  type DmxFixture,
  type DmxRig,
  type WireSenderId,
} from '../types'
import type { DmxValuesPayload } from '../../shared/ipcTypes'
import { blackoutUniverse } from '../helpers/dmxHelpers'
import { scaleDmxValueByPercent } from '../helpers/brightnessScaling'
import { MASTER_DIMMER_MAX_PERCENT, type MasterOutputState } from './MasterOutputState'
import type { AccessoryRow } from './AccessoryOutputState'
import { accessoryChannels } from './publisherAccessoryOutput'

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

/**
 * The channels of a frame the master output acts on. A fixture emits colour times dimmer, so the
 * level scales its dimmer channel, or its colour when it has none, and light follows the fader.
 * Blackout zeroes those, the rest of its colour and its strobe channel. Pan, tilt and pinned
 * `fixed` channels are in neither set, so aim and fixture mode survive both.
 */
export interface MasterChannelPlan {
  readonly level: ReadonlySet<number>
  readonly blackoutOnly: ReadonlySet<number>
  /** Blackout zeroes all 512 channels and the level applies to none, for the console. */
  readonly wholeUniverse: boolean
}

/** The console's frames: a raw takeover the level leaves alone and blackout darkens entirely. */
export const CONSOLE_CHANNEL_PLAN: MasterChannelPlan = {
  level: new Set(),
  blackoutOnly: new Set(),
  wholeUniverse: true,
}

const COLOUR_CHANNELS = ['red', 'green', 'blue'] as const

/** The plan for a frame of these fixtures. A channel two of them share scales if either's does. */
export function buildMasterChannelPlan(fixtures: Iterable<DmxFixture>): MasterChannelPlan {
  const level = new Set<number>()
  const blackoutOnly = new Set<number>()
  for (const fixture of fixtures) {
    const channels: ChannelView = fixture.channels
    const colour = [
      ...COLOUR_CHANNELS.map((name) => channels[name]),
      ...(fixture.extraChannels ?? []).filter((e) => e.type !== 'fixed').map((e) => e.channel),
    ]
    const dimmed = hasDimmerChannel(fixture)
    const scaled = dimmed ? [channels.masterDimmer] : colour
    for (const channel of scaled) {
      if (channel !== undefined && isValidDmxChannel(channel)) level.add(channel)
    }
    for (const channel of [...(dimmed ? colour : []), channels.strobeChannel]) {
      if (channel !== undefined && isValidDmxChannel(channel)) blackoutOnly.add(channel)
    }
  }
  for (const channel of level) blackoutOnly.delete(channel)
  return { level, blackoutOnly, wholeUniverse: false }
}

const CONSOLE_BLACKOUT = blackoutUniverse()

/**
 * `plan` with blackout also zeroing `channels`, for the accessory channels on a wire. A channel a
 * light on the same wire scales stays in `level`, so an accessory there follows the master dimmer.
 */
function withBlackoutChannels(plan: MasterChannelPlan, channels: number[]): MasterChannelPlan {
  if (channels.length === 0) return plan
  const blackoutOnly = new Set(plan.blackoutOnly)
  for (const channel of channels) {
    if (!plan.level.has(channel)) blackoutOnly.add(channel)
  }
  return { ...plan, blackoutOnly }
}

/**
 * A frame as the master output leaves it. Returns `buffer` itself when the controls change
 * nothing, and a new object otherwise.
 */
export function applyMasterToFrame(
  buffer: Record<number, number>,
  plan: MasterChannelPlan,
  master: Pick<MasterOutputState, 'getOutputPercent' | 'isBlackoutActive'>,
): Record<number, number> {
  const blackout = master.isBlackoutActive()
  const percent = master.getOutputPercent()
  if (blackout && plan.wholeUniverse) return CONSOLE_BLACKOUT
  if (!blackout && (percent === MASTER_DIMMER_MAX_PERCENT || plan.level.size === 0)) return buffer

  const out = { ...buffer }
  for (const channel of plan.level) {
    const value = out[channel]
    if (value !== undefined) out[channel] = scaleDmxValueByPercent(value, percent)
  }
  if (blackout) {
    for (const channel of plan.blackoutOnly) {
      if (out[channel] !== undefined) out[channel] = 0
    }
  }
  return out
}

/** Whether two routings reach a common output, where `undefined` reaches every output. */
function sharesOutput(a: WireSenderId[] | undefined, b: WireSenderId[] | undefined): boolean {
  return a === undefined || b === undefined || a.some((wireId) => b.includes(wireId))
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
  private accessoryPreviewPlan: MasterChannelPlan | null = null

  constructor(
    private readonly master: Pick<MasterOutputState, 'getOutputPercent' | 'isBlackoutActive'>,
  ) {}

  public setRigs(rigs: ReadonlyMap<string, PlannedRig>): void {
    this.rigs = [...rigs]
    this.rigPlans.clear()
    for (const [rigId, { manager }] of this.rigs) {
      this.rigPlans.set(rigId, buildMasterChannelPlan(manager.getAllDmxLights().values()))
    }
    this.slotPlans.clear()
    this.accessoryPreviewPlan = null
  }

  /** Takes the accessory rows whose channels or routing changed. */
  public setAccessoryRows(rows: readonly AccessoryRow[]): void {
    this.accessoryRows = rows
    this.slotPlans.clear()
    this.accessoryPreviewPlan = null
  }

  /** The plan for a wire slot's frame, over the rigs and accessories routed to it. */
  public slot(wireId: WireSenderId): MasterChannelPlan {
    let plan = this.slotPlans.get(wireId)
    if (plan === undefined) {
      const fixtures = this.rigs
        .filter(([, { rig }]) => rig.outputs === undefined || rig.outputs.includes(wireId))
        .flatMap(([, { manager }]) => [...manager.getAllDmxLights().values()])
      plan = withBlackoutChannels(
        buildMasterChannelPlan(fixtures),
        accessoryChannels(this.accessoryRows, wireId),
      )
      this.slotPlans.set(wireId, plan)
    }
    return plan
  }

  /**
   * The accessory preview's plan, as the wire slots treat each row: blackout zeroes every row, and
   * the level scales a row whose channel a rig sharing one of its outputs scales.
   */
  private accessoryPreview(): MasterChannelPlan {
    if (this.accessoryPreviewPlan !== null) return this.accessoryPreviewPlan
    const level = new Set<number>()
    const blackoutOnly = new Set<number>()
    for (const row of this.accessoryRows) {
      const dimmed = this.rigs.some(
        ([rigId, { rig }]) =>
          sharesOutput(rig.outputs, row.outputs) &&
          this.rigPlans.get(rigId)?.level.has(row.channel),
      )
      if (dimmed) level.add(row.channel)
      else blackoutOnly.add(row.channel)
    }
    for (const channel of level) blackoutOnly.delete(channel)
    this.accessoryPreviewPlan = { level, blackoutOnly, wholeUniverse: false }
    return this.accessoryPreviewPlan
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
      const plan = this.rigPlans.get(rigId)
      rigBuffers[rigId] = plan ? applyMasterToFrame(buffer, plan, this.master) : buffer
    }
    if (payload.accessories === undefined) return { kind: 'rigs', rigBuffers }
    return {
      kind: 'rigs',
      rigBuffers,
      accessories: applyMasterToFrame(payload.accessories, this.accessoryPreview(), this.master),
    }
  }
}
