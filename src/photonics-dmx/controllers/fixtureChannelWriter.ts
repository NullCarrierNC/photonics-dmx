import {
  isCustomFixture,
  isFixtureType,
  strobeSpeedChannel,
  type DmxFixture,
  type DmxLight,
} from '../types'
import type { StrobeSpeedSlot } from '../cues/types/cueTypes'
import {
  applyChannelMixPlan,
  buildChannelMixPlan,
  type ChannelMixPlan,
} from '../helpers/colorChannelMixer'
import { buildBrightnessScaleMap, scaleDmxValueByPercent } from '../helpers/brightnessScaling'
import { hasHardwareStrobeChannel } from '../helpers/strobeChannelRigInspection'
import { channelsOutsideUniverse, resolveStrobeValues } from '../helpers/rigTemplateSync'
import { foldsIntensityIntoColour, intensityDimmerRows } from './masterOutputChannels'
import { createLogger } from '../../shared/logger'
const log = createLogger('FixtureChannelWriter')

/** A fixture's added dimmer channels, by what the writer puts on them. */
interface DimmerChannelWrites {
  /** Held open at full, ahead of the other channels. */
  readonly open: readonly number[]
  /** Given the intensity, after the other channels. */
  readonly driven: readonly number[]
}

/**
 * Splits a fixture's added dimmer channels. One with a master dimmer of its own drives every one.
 * A dimmerless fixture and a custom light drive the ones that carry the intensity
 * ({@link intensityDimmerRows}) and hold the rest open.
 */
function dimmerChannelWrites(fixture: DmxFixture, dimmerless: boolean): DimmerChannelWrites {
  const drivesAll = !isCustomFixture(fixture) && !dimmerless
  const carrying = drivesAll ? [] : intensityDimmerRows(fixture)
  const open: number[] = []
  const driven: number[] = []
  for (const extra of fixture.extraChannels ?? []) {
    if (extra.type !== 'dimmer') continue
    if (drivesAll || carrying.includes(extra)) driven.push(extra.channel)
    else open.push(extra.channel)
  }
  return { open, driven }
}

/**
 * Whether a fixture's own strobe-speed channel chops while `slot` is active: a light in its rig's
 * strobe group whose strobe channel is a DMX address. Physical strobe fixtures have no RGB to latch
 * and no per-cue `strobeValues`, so they never do.
 */
export function strobeChannelChops(
  fixture: DmxFixture,
  inStrobeGroup: boolean,
  slot: StrobeSpeedSlot | null,
): boolean {
  return slot != null && inStrobeGroup && hasHardwareStrobeChannel(fixture)
}

/** An intensity as a 0 to 255 level, with anything not finite as dark. */
function clampLevel(intensity: number): number {
  return Number.isFinite(intensity) ? Math.max(0, Math.min(255, intensity)) : 0
}

/** A colour value at `level` out of 255, rounded to a DMX step. Full level returns it as is. */
function scaleByLevel(value: number, level: number): number {
  return level === 255 ? value : Math.round((value * level) / 255)
}

/** Finds the fixture template a rig light names, read on every strobe channel write. */
export type FixtureTemplateLookup = (fixtureId: string) => DmxFixture | undefined

/** A light's values once the colour stages have run, ready to address. */
export interface LightOutput {
  red: number
  green: number
  blue: number
  intensity: number
  pan: number
  tilt: number
}

/**
 * Turns a light's resolved colour into bytes at its fixture's DMX addresses, one rig at a time.
 * Every write is range-checked, clamped and copied to each wire buffer the rig targets, with the
 * fixture's brightness scaling on the wire copy only. Faults report once per light until the rigs
 * change.
 */
export class FixtureChannelWriter {
  constructor(private readonly templateFor: FixtureTemplateLookup = () => undefined) {}

  /** Light ids already reported for out-of-range channel numbers. */
  private _reportedBadChannelLights = new Set<string>()
  /** Light ids already reported for excluded extra channels. Separate from the range set, so a
   *  fixture with both faults reports both. */
  private _reportedInvalidExtraLights = new Set<string>()
  /** Light ids already reported for a fixture type this build does not know. */
  private _reportedUnknownTypeLights = new Set<string>()
  /** Light ids already checked for channels their address leaves outside the universe. */
  private _universeCheckedLights = new Set<string>()
  /**
   * Colour-mixing plans keyed by fixture object identity. `syncDmxLightWithTemplate` replaces a
   * fixture object whenever its channels or extras change and returns the same reference
   * otherwise, so identity is the dirty signal and the WeakMap lets go of dropped rigs' fixtures.
   * `null` means no mixing is needed, and is cached too.
   */
  private _mixPlans = new WeakMap<DmxFixture, ChannelMixPlan | null>()
  /** Brightness scale maps, keyed on identity like {@link _mixPlans}. */
  private _scaleMaps = new WeakMap<DmxFixture, Map<number, number> | null>()
  /** Whether a fixture's colour takes its intensity, keyed on identity like {@link _mixPlans}. */
  private _foldsIntensity = new WeakMap<DmxFixture, boolean>()
  /** Each fixture's added dimmer channels, keyed on identity like {@link _mixPlans}. */
  private _dimmerChannels = new WeakMap<DmxFixture, DimmerChannelWrites>()

  // Where writes land, re-pointed per rig and per light.
  private _wireBuffers: ReadonlyArray<Record<number, number>> = []
  private _ipcBuffer: Record<number, number> | null = null
  private _lightId = ''
  /** Brightness trim for the light being written. Cleared before fixed writes, since a pinned
   *  constant reaches the wire verbatim even on a scaled address. */
  private _scaleMap: Map<number, number> | null = null
  /** The colour of the light being written, once its level is on it. */
  private readonly _colour = { red: 0, green: 0, blue: 0 }
  /** The mixer's writer, bound once. */
  private readonly _mixWrite = (channel: number, value: number): void =>
    this._write(channel, value, 'mixed channel')

  /** Points writes at a rig's wire buffers and its IPC buffer, when IPC is on. */
  public beginRig(
    wireBuffers: ReadonlyArray<Record<number, number>>,
    ipcBuffer: Record<number, number> | null,
  ): void {
    this._wireBuffers = wireBuffers
    this._ipcBuffer = ipcBuffer
  }

  /** Lets a fault reported under an earlier rig configuration report again. */
  public resetFaultReports(): void {
    this._reportedBadChannelLights.clear()
    this._reportedInvalidExtraLights.clear()
    this._reportedUnknownTypeLights.clear()
    this._universeCheckedLights.clear()
  }

  /**
   * Writes one light. `strobeSlot` is the active speed while the light's own strobe channel is
   * chopping, and null otherwise.
   */
  public writeLight(
    lightId: string,
    fixture: DmxLight,
    output: Readonly<LightOutput>,
    strobeSlot: StrobeSpeedSlot | null,
    additiveWhite: boolean,
  ): void {
    if (!this._isKnownType(lightId, fixture)) return
    this._lightId = lightId
    this._scaleMap = this._scaleMapFor(fixture)
    this._reportOutsideUniverse(lightId, fixture)

    // A fixture emits its colour times its dimmer. One whose master address is shared has no
    // dimmer of its own and shows its colour channels as they stand, so the intensity scales the
    // colour and the master address gets no write of its own. An invalid master address is written
    // like any other channel, which skips and reports it.
    const dimmerless = this._foldsIntensityOf(fixture)
    const level = dimmerless ? clampLevel(output.intensity) : 255
    const colour = this._colour
    colour.red = scaleByLevel(output.red, level)
    colour.green = scaleByLevel(output.green, level)
    colour.blue = scaleByLevel(output.blue, level)

    // The added dimmer channels that carry no intensity stay open: every one of a dimmerless
    // fixture, and one of a custom light on the address of another of its channels. A dimmer
    // wired there shows the colour as the writer puts it out. They go first, so any other channel
    // of the fixture on the same address keeps its own value.
    const dimmerChannels = this._dimmerChannelsOf(fixture, dimmerless)
    for (const channel of dimmerChannels.open) this._writeUsed(channel, 255, 'dimmer channel')

    // With a plan, the mixer owns the colour channels (named red, green, blue and white, plus any
    // extras). It splits the rgb into the fixture's declared emitters and writes what is left back
    // to the rgb channels. Without one, the switch below writes them.
    const mixPlan = this._mixPlanFor(fixture)
    if (mixPlan) {
      this._warnInvalidExtras(lightId, mixPlan)
      applyChannelMixPlan(
        mixPlan,
        colour.red,
        colour.green,
        colour.blue,
        this._mixWrite,
        additiveWhite,
      )
    }

    for (const [channelName, channelNumber] of Object.entries(fixture.channels)) {
      let value: number = 0

      switch (channelName) {
        case 'red':
        case 'green':
        case 'blue':
          // The mixer owns these when there is a plan.
          if (mixPlan) continue
          value = colour[channelName]
          break
        case 'masterDimmer':
          if (dimmerless) continue
          // The master is the light's address, so one that is not an address is a fault.
          this._write(channelNumber, output.intensity, channelName)
          continue
        case 'pan':
          value = output.pan
          break
        case 'tilt':
          value = output.tilt
          break
        case 'strobeChannel':
          value = strobeSlot ? this._strobeChannelValue(fixture, strobeSlot) : 0
          break
        default:
          continue
      }

      this._writeUsed(channelNumber, value, channelName)
    }

    // The other added dimmer channels carry the intensity, as a master dimmer of its own does.
    for (const channel of dimmerChannels.driven) {
      this._writeUsed(channel, output.intensity, 'dimmer channel')
    }

    // A custom light holds its strobe speed channel among its added channels.
    if (isCustomFixture(fixture)) {
      const strobeChannel = strobeSpeedChannel(fixture)
      if (strobeChannel !== undefined) {
        const speed = strobeSlot ? this._strobeChannelValue(fixture, strobeSlot) : 0
        this._writeUsed(strobeChannel, speed, 'strobe speed channel')
      }
    }

    // Fixed channels go last on every frame, so one that collides with a base channel of the same
    // fixture wins, matching the unvisited pass and the console and calibration seeds. The editor
    // warns about duplicate numbers without blocking them, so this state reaches the wire.
    if (mixPlan) {
      this._scaleMap = null
      for (const fw of mixPlan.fixedWrites) this._write(fw.channel, fw.value, 'fixed channel')
    }
  }

  /**
   * Writes what fixtures no light state reached this frame still put on the wire: the pinned fixed
   * channels of planned fixtures, and the strobe channel of each whose hardware strobe is chopping
   * for `strobeSlot` as a member of `strobeLightIds`, its rig's strobe group. Colour channels
   * need a state, so nothing else goes out.
   */
  public writeUnvisited(
    fixtures: ReadonlyMap<string, DmxLight>,
    visited: ReadonlySet<string>,
    strobeLightIds: ReadonlySet<string>,
    strobeSlot: StrobeSpeedSlot | null,
  ): void {
    this._scaleMap = null
    for (const [lightId, fixture] of fixtures) {
      if (visited.has(lightId) || !this._isKnownType(lightId, fixture)) continue
      this._lightId = lightId
      this._reportOutsideUniverse(lightId, fixture)
      const strobeChannel = strobeSpeedChannel(fixture)
      if (
        strobeSlot &&
        typeof strobeChannel === 'number' &&
        strobeChannelChops(fixture, strobeLightIds.has(lightId), strobeSlot)
      ) {
        this._write(strobeChannel, this._strobeChannelValue(fixture, strobeSlot), 'strobeChannel')
      }
      const plan = this._mixPlanFor(fixture)
      if (!plan) continue
      this._warnInvalidExtras(lightId, plan)
      for (const fw of plan.fixedWrites) this._write(fw.channel, fw.value, 'fixed channel')
    }
  }

  private _strobeChannelValue(light: DmxLight, slot: StrobeSpeedSlot): number {
    return resolveStrobeValues(light, this.templateFor(light.fixtureId))[slot]
  }

  /** Writes a channel the fixture uses. One at 0 is not used, and nothing goes out for it. */
  private _writeUsed(channelNumber: number, value: number, channelLabel: string): void {
    if (channelNumber !== 0) this._write(channelNumber, value, channelLabel)
  }

  private _write(channelNumber: number, value: number, channelLabel: string): void {
    // DMX addresses run 1 to 512. Anything else (a master at 0, or NaN, negative or huge from a
    // bad config already on disk) must not become a buffer key the wire senders index with, so it
    // is skipped and reported once per light. Mixer channels are validated when the plan is built,
    // so only the switch and the dimmer channels reach this branch.
    if (!Number.isInteger(channelNumber) || channelNumber < 1 || channelNumber > 512) {
      if (!this._reportedBadChannelLights.has(this._lightId)) {
        this._reportedBadChannelLights.add(this._lightId)
        log.warn(
          `Light ${this._lightId}: channel "${channelLabel}" = ${channelNumber} is outside DMX 1-512; skipping`,
        )
      }
      return
    }
    const clamped = Number.isFinite(value) ? Math.max(0, Math.min(255, value)) : 0
    // Scaling is a property of the fixture, so the wire gets it and the IPC buffer keeps cue
    // intent. The preview re-applies it on request, rounding through the same helper.
    const scalePercent = this._scaleMap?.get(channelNumber)
    const wireValue =
      scalePercent === undefined ? clamped : scaleDmxValueByPercent(clamped, scalePercent)
    for (const buffer of this._wireBuffers) {
      buffer[channelNumber] = wireValue
    }
    if (this._ipcBuffer !== null) {
      this._ipcBuffer[channelNumber] = clamped
    }
  }

  /**
   * Reports, once per light, the channels its template routes that its address leaves outside the
   * universe. They read 0 on the light, the same as a channel the template does not use.
   */
  private _reportOutsideUniverse(lightId: string, light: DmxLight): void {
    if (this._universeCheckedLights.has(lightId)) return
    this._universeCheckedLights.add(lightId)
    const template = this.templateFor(light.fixtureId)
    if (!template) return
    const outside = channelsOutsideUniverse(light, template)
    if (outside.length === 0) return
    log.warn(
      `Light ${lightId}: ${outside.join(', ')} fall outside DMX 1-512 at this address; skipping`,
    )
  }

  /**
   * Whether this build knows the fixture's type, reporting one it does not once per light. Every
   * load and save boundary parses fixtures, which refuses an unknown type, and this check keeps
   * one that reaches the writer another way off the wire.
   */
  private _isKnownType(lightId: string, fixture: DmxFixture): boolean {
    if (isFixtureType(fixture.fixture)) return true
    if (!this._reportedUnknownTypeLights.has(lightId)) {
      this._reportedUnknownTypeLights.add(lightId)
      log.error(`Light ${lightId}: fixture type "${String(fixture.fixture)}" is unknown; skipping`)
    }
    return false
  }

  private _mixPlanFor(fixture: DmxFixture): ChannelMixPlan | null {
    if (this._mixPlans.has(fixture)) return this._mixPlans.get(fixture)!
    const plan = buildChannelMixPlan(fixture)
    this._mixPlans.set(fixture, plan)
    return plan
  }

  private _foldsIntensityOf(fixture: DmxFixture): boolean {
    let folds = this._foldsIntensity.get(fixture)
    if (folds === undefined) {
      folds = foldsIntensityIntoColour(fixture)
      this._foldsIntensity.set(fixture, folds)
    }
    return folds
  }

  private _dimmerChannelsOf(fixture: DmxFixture, dimmerless: boolean): DimmerChannelWrites {
    let writes = this._dimmerChannels.get(fixture)
    if (writes === undefined) {
      writes = dimmerChannelWrites(fixture, dimmerless)
      this._dimmerChannels.set(fixture, writes)
    }
    return writes
  }

  private _scaleMapFor(fixture: DmxFixture): Map<number, number> | null {
    if (this._scaleMaps.has(fixture)) return this._scaleMaps.get(fixture)!
    const scaleMap = buildBrightnessScaleMap(fixture)
    this._scaleMaps.set(fixture, scaleMap)
    return scaleMap
  }

  /**
   * Reports a plan's excluded extra channels once per light. Both passes call it, so a fixture no
   * cue addresses still explains its dead mode channel.
   */
  private _warnInvalidExtras(lightId: string, plan: ChannelMixPlan): void {
    if (plan.invalidChannels.length === 0) return
    if (this._reportedInvalidExtraLights.has(lightId)) return
    this._reportedInvalidExtraLights.add(lightId)
    log.warn(
      `Light ${lightId}: skipping invalid extra channels: ${plan.invalidChannels.join(', ')}`,
    )
  }
}
