/**
 * Owns one rig's worth of RB3 StageKit render state and operations: the cached
 * `StageKitLightMapper` sized to that rig's light count, per-DMX-light colour-bank
 * blending state (`lightColorState`, `colorToLights`, `pendingUpdates`), the rig's active strobe
 * effects + intervals, and every method that issues `setState` / `blackout` against the rig's own
 * `Sequencer`.
 *
 * The coordinator (`Rb3StageKitDirectProcessor`) holds a `Map<rigId, Rb3StageKitRigProcessor>`
 * and fans every gameplay event out to each rig instance, so secondary rigs render the
 * same StageKit data against their own light layout instead of seeing nothing.
 */
import { DmxLightManager } from '../controllers/DmxLightManager'
import { strobeChannelChops } from '../controllers/fixtureChannelWriter'
import { firstFlashMs, shortestStrobeHalfMs } from '../controllers/outputPacing'
import { ILightingController } from '../controllers/sequencer/interfaces'
import {
  STAGEKIT_MIN_RIG_LIGHTS,
  StageKitLightMapper,
  stageKitMapperMode,
} from './StageKitLightMapper'
import { StageKitConfig } from '../listeners/RB3/StageKitTypes'
import { getColor } from '../helpers/dmxHelpers'
import { Color, RGBIO, TrackedLight } from '../types'
import { createLogger } from '../../shared/logger'
import { monotonicNowMs } from '../../shared/time'
const log = createLogger('Rb3StageKitRigProcessor')

type StrobeType = 'slow' | 'medium' | 'fast' | 'fastest'

interface ActiveStrobeEffect {
  type: StrobeType
  positions: number[]
  /** Cancels the run's timers. */
  stop?: () => void
  /** Runs {@link Rb3StageKitRigProcessor.holdFirstFlash} for this run. */
  holdFirstFlash?: () => void
  targetLights: TrackedLight[]
  /** Strobe-row lights outside the front/back set, which have no colour bank to go back to. */
  dedicatedLights: TrackedLight[]
}

interface PendingUpdate {
  colors: Set<string>
  timeout: NodeJS.Timeout | null
}

const ACCUMULATION_DELAY_MS = 5

export class Rb3StageKitRigProcessor {
  public readonly rigId: string

  private readonly lightManager: DmxLightManager
  private readonly sequencer: ILightingController
  private readonly config: StageKitConfig

  private readonly lightMapper: StageKitLightMapper

  // Per-light colour blending state. Keys are DMX light indices.
  private lightColorState = new Map<number, Set<string>>()
  private colorToLights = new Map<string, Set<number>>()
  private pendingUpdates = new Map<number, PendingUpdate>()

  // Active strobe effects keyed by effect name (`stagekit-strobe-{rigId}-{type}`).
  private activeStrobeEffects = new Map<string, ActiveStrobeEffect>()
  // DMX light indices in the white half of a flash. Colour writes to them wait for the dark half.
  private strobedLights = new Set<number>()
  // When the white half of the running strobe's flash began and when it is due to end, or null
  // while none is white.
  private strobeLitAt: number | null = null
  private strobeLitUntil: number | null = null

  /**
   * @param inputsHeld Whether input dispatch is held, which keeps the strobe flashes and the
   *   colours still waiting to land off the sequencer.
   */
  constructor(
    rigId: string,
    lightManager: DmxLightManager,
    sequencer: ILightingController,
    config: StageKitConfig,
    private readonly inputsHeld: () => boolean = () => false,
  ) {
    this.rigId = rigId
    this.lightManager = lightManager
    this.sequencer = sequencer
    this.config = config

    const numLights = this.lightManager.getTotalDmxLightCount()
    const dmxLightCount = stageKitMapperMode(numLights)
    if (dmxLightCount === null) {
      throw new Error(
        `StageKit rig ${rigId} requires at least ${STAGEKIT_MIN_RIG_LIGHTS} DMX lights, but only ${numLights} are configured`,
      )
    }
    log.info(`Rig ${rigId}: ${numLights} lights → StageKit mode ${dmxLightCount}`)

    this.lightMapper = new StageKitLightMapper(dmxLightCount)

    for (const c of ['red', 'green', 'blue', 'yellow']) {
      this.colorToLights.set(c, new Set())
    }
  }

  // ── Public render API (called by the coordinator) ────────────────────────────────────

  public applyLightData(positions: number[], color: string): void {
    if (positions.length === 0) {
      // Empty positions means "no LEDs lit for this colour bank". Clear this colour
      // from every light it currently lives on.
      if (color !== 'off') {
        this.clearColorFromAllLights(color)
      }
      return
    }
    const dmxLightIndices = this.lightMapper.mapLedPositionsToDmxLights(positions)
    this.updateColorBank(color, dmxLightIndices)
  }

  /**
   * Strobe the rig's strobe lights. `startedAt` (monotonic ms) is when the strobe began, which sets
   * the flash phase, so a rig that joins a running strobe flashes with the rigs already on it.
   *
   * A light whose own strobe channel chops is left to it: a front/back one keeps its colour banks,
   * and a strobe-row one holds white until the strobe ends. Every other strobe light flashes white,
   * a front/back one back to its colour banks and a strobe-row one back to black.
   */
  public applyStrobeEffect(strobeType: StrobeType, startedAt = monotonicNowMs()): void {
    const strobeLights = this.lightManager.getLights(['strobe'], 'all')
    const allLights = this.lightManager.getLights(['front', 'back'], 'all') ?? []

    if (!strobeLights || strobeLights.length === 0) {
      log.info(`Rig ${this.rigId}: no strobe lights configured`)
      return
    }

    // Every light here is in the strobe group, so its own strobe channel decides the chop.
    const channelChops = (light: TrackedLight): boolean => {
      const fixture = this.lightManager.getDmxLight(light.id)
      return fixture !== undefined && strobeChannelChops(fixture, true, strobeType)
    }
    const targetLights: TrackedLight[] = []
    const dmxLightIndices: number[] = []
    const dedicatedFlash: TrackedLight[] = []
    const dedicatedHeld: TrackedLight[] = []
    for (const strobeLight of strobeLights) {
      const idx = allLights.findIndex((light) => light.id === strobeLight.id)
      if (idx !== -1) {
        if (!channelChops(strobeLight)) {
          targetLights.push(allLights[idx])
          dmxLightIndices.push(idx)
        }
      } else if (channelChops(strobeLight)) {
        dedicatedHeld.push(strobeLight)
      } else {
        dedicatedFlash.push(strobeLight)
      }
    }

    const white = getColor('white', 'max')
    // No tempo in RB3E, so fixed halves. A slow lit and dark pair outlasts the game's 200 ms pulse.
    let nominalInterval: number
    switch (strobeType) {
      case 'slow':
        nominalInterval = 110
        break
      case 'medium':
        nominalInterval = 80
        break
      case 'fast':
        nominalInterval = 60
        break
      case 'fastest':
        nominalInterval = 50
        break
      default:
        nominalInterval = 80
    }

    // Asked to go faster than the frames and the wire can show, the frames or the sends sample
    // the same half and the lights hold it, so the run slows to what they can show.
    const shortestHalfMs = shortestStrobeHalfMs(
      this.sequencer.getFrameIntervalMs(),
      this.sequencer.getOutputRateHz(),
    )
    const strobeInterval = Math.max(nominalInterval, shortestHalfMs)
    if (strobeInterval !== nominalInterval) {
      log.info(
        `Rig ${this.rigId}: ${strobeType} strobe runs at ${strobeInterval}ms, the fastest this clock and output rate show`,
      )
    }

    // The name carries the rigId so two rigs running the same strobe type don't collide, and
    // nothing else, so a repeated packet addresses the run already going rather than starting a
    // second one alongside it.
    const effectName = this.strobeEffectName(strobeType)
    if (this.activeStrobeEffects.has(effectName)) {
      return
    }
    // A rig strobes at one rate, so a new type replaces whatever is running.
    for (const running of [...this.activeStrobeEffects.keys()]) {
      this.stopStrobeEffect(running)
    }
    this.activeStrobeEffects.set(effectName, {
      type: strobeType,
      positions: dmxLightIndices,
      targetLights,
      dedicatedLights: [...dedicatedFlash, ...dedicatedHeld],
    })
    if (dedicatedHeld.length > 0) {
      this.sequencer.setState(dedicatedHeld, white, 0)
    }
    this.startStrobeEffect(
      effectName,
      targetLights,
      dedicatedFlash,
      white,
      strobeInterval,
      dmxLightIndices,
      startedAt,
    )
  }

  /** When the flash this rig shows now turned white, for a stop to hold until it has shown. */
  public litSince(): number | null {
    return this.strobeLitAt
  }

  /** When the flash this rig shows now is due to turn dark. */
  public litUntil(): number | null {
    return this.strobeLitUntil
  }

  /**
   * Holds the first flash for {@link firstFlashMs} from the strobe command while it is lit, so a
   * strobe stopped inside it reaches the wire whole. Later flashes are left alone.
   */
  public holdFirstFlash(): void {
    for (const effect of this.activeStrobeEffects.values()) effect.holdFirstFlash?.()
  }

  /**
   * How long the first flash of a strobe stopped inside it stays lit on this rig, counted from the
   * strobe command.
   */
  public firstFlashMs(): number {
    return firstFlashMs(this.sequencer.getFrameIntervalMs(), this.sequencer.getOutputRateHz())
  }

  /** The one name a given strobe type runs under on this rig. */
  private strobeEffectName(strobeType: StrobeType): string {
    return `stagekit-strobe-${this.rigId}-${strobeType}`
  }

  /** Cancel one strobe run and hand its lights back to the blender. */
  private stopStrobeEffect(effectName: string): void {
    const effectData = this.activeStrobeEffects.get(effectName)
    this.activeStrobeEffects.delete(effectName)
    if (!effectData) {
      return
    }
    effectData.stop?.()
    this.strobeLitAt = null
    this.strobeLitUntil = null
    if (effectData.dedicatedLights.length > 0) {
      this.sequencer.setState(effectData.dedicatedLights, getColor('black', 'medium'), 0)
    }
    if (effectData.targetLights) {
      // restoreColorsAfterStrobe keys strobedLights and the reblend by DMX light index, so
      // pass the stored DMX indices (effectData.positions).
      try {
        this.restoreColorsAfterStrobe(effectData.targetLights, effectData.positions)
      } catch (err) {
        log.error(`Rig ${this.rigId}: failed to reblend after a strobe:`, err)
      }
    }
  }

  /** Stop every strobe run on the rig. A StageKit strobe off is a whole-rig command. */
  public clearStrobeEffects(): void {
    for (const effectName of [...this.activeStrobeEffects.keys()]) {
      this.stopStrobeEffect(effectName)
    }
  }

  /** Clear every colour bank. A light the strobe holds white goes dark when the strobe stops. */
  public clearColorBanks(): void {
    for (const color of this.colorToLights.keys()) {
      this.clearColorFromAllLights(color)
    }
  }

  public clearColorFromAllLights(color: string): void {
    const lightsWithColor = this.colorToLights.get(color) || new Set()
    for (const lightIndex of lightsWithColor) {
      if (this.lightColorState.has(lightIndex)) {
        this.lightColorState.get(lightIndex)!.delete(color)
      }
      this.triggerReblend(lightIndex)
    }
    this.colorToLights.set(color, new Set())
  }

  /** Clear every per-light state map, cancel pending updates, stop strobe intervals,
   *  and blackout the rig's sequencer. */
  public async turnOffAllLights(): Promise<void> {
    try {
      this.lightColorState.clear()
      for (const colorSet of this.colorToLights.values()) {
        colorSet.clear()
      }
      for (const pendingUpdate of this.pendingUpdates.values()) {
        if (pendingUpdate.timeout) {
          clearTimeout(pendingUpdate.timeout)
        }
      }
      this.pendingUpdates.clear()

      for (const effectName of [...this.activeStrobeEffects.keys()]) {
        this.stopStrobeEffect(effectName)
      }
      this.strobedLights.clear()
      log.info(`Rig ${this.rigId}: blacking out sequencer`)
      await this.sequencer.blackout(0)
    } catch (error) {
      log.error(`Rig ${this.rigId}: error turning off all lights:`, error)
    }
  }

  public async blackoutSequencer(): Promise<void> {
    await this.sequencer.blackout(0)
  }

  /** Cancel timers and intervals owned by this rig. Use when a rig is removed from the
   *  active set so we don't keep ticking against a torn-down sequencer. */
  public dispose(): void {
    for (const pendingUpdate of this.pendingUpdates.values()) {
      if (pendingUpdate.timeout) clearTimeout(pendingUpdate.timeout)
    }
    this.pendingUpdates.clear()
    for (const effectData of this.activeStrobeEffects.values()) {
      effectData.stop?.()
    }
    this.activeStrobeEffects.clear()
    this.strobedLights.clear()
    this.lightColorState.clear()
    this.colorToLights.clear()
  }

  // ── Diagnostics ──────────────────────────────────────────────────────────────────────

  public getActiveLightSummary(): {
    activeLights: string[]
    activeStrobeEffects: string[]
    strobedLights: number[]
  } {
    const activeLights: string[] = []
    for (const [lightIndex, colors] of this.lightColorState.entries()) {
      if (colors.size > 0) {
        activeLights.push(
          `Rig ${this.rigId} Light ${lightIndex}: [${Array.from(colors).join(', ')}]`,
        )
      }
    }
    const activeStrobeEffects: string[] = []
    for (const [effectName, effectData] of this.activeStrobeEffects.entries()) {
      activeStrobeEffects.push(
        `${effectName}: ${effectData.type} strobe on positions [${effectData.positions.join(', ')}]`,
      )
    }
    return {
      activeLights,
      activeStrobeEffects,
      strobedLights: Array.from(this.strobedLights),
    }
  }

  public getConfig(): StageKitConfig {
    return this.config
  }

  /**
   * Public proxy to the rig's internal `blendColors` helper so the coordinator's
   * `getColorBlendingInfo` diagnostic can compute blends without reaching into private
   * state. The blend itself is rig-independent (a pure function of the colour set), so
   * any rig can compute it; the method lives here for proximity to the colour helpers.
   */
  public blendColorsPublic(colors: string[]): RGBIO {
    return this.blendColors(colors)
  }

  // ── Private helpers (per-light blending machinery) ───────────────────────────────────

  private startStrobeEffect(
    effectName: string,
    targetLights: TrackedLight[],
    dedicatedLights: TrackedLight[],
    color: RGBIO,
    interval: number,
    dmxLightIndices: number[],
    startedAt: number,
  ): void {
    // The strobe starts lit, so a strobe the game holds for a single interval still shows one
    // flash. Each later half starts on a multiple of the interval from the first one's end.
    const sinceFirstLit = Math.max(0, monotonicNowMs() - startedAt) - interval
    let isOn = sinceFirstLit < 0 || Math.floor(sinceFirstLit / interval) % 2 === 1
    const untilToggle = sinceFirstLit < 0 ? -sinceFirstLit : interval - (sinceFirstLit % interval)
    const flashing = [...targetLights, ...dedicatedLights]
    if (flashing.length === 0) {
      return
    }
    const flashOn = (litMs: number): void => {
      for (const lightIndex of dmxLightIndices) {
        this.strobedLights.add(lightIndex)
      }
      this.strobeLitAt = monotonicNowMs()
      this.strobeLitUntil = this.strobeLitAt + litMs
      this.sequencer.setState(flashing, color, 0)
    }
    if (isOn) {
      flashOn(untilToggle)
    }
    const toggle = (): void => {
      if (this.inputsHeld()) return
      if (isOn) {
        try {
          this.restoreColorsAfterStrobe(targetLights, dmxLightIndices)
          if (dedicatedLights.length > 0) {
            this.sequencer.setState(dedicatedLights, getColor('black', 'medium'), 0)
          }
        } catch (err) {
          log.error(`Rig ${this.rigId}: failed to reblend after a strobe:`, err)
        }
        isOn = false
        this.strobeLitAt = null
        this.strobeLitUntil = null
      } else {
        flashOn(interval)
        isOn = true
      }
    }
    let repeat: NodeJS.Timeout | null = null
    const firstToggle = (): void => {
      first = null
      toggle()
      repeat = setInterval(toggle, interval)
    }
    let first: NodeJS.Timeout | null = setTimeout(firstToggle, untilToggle)
    const effect = this.activeStrobeEffects.get(effectName)!
    effect.stop = () => {
      if (first) clearTimeout(first)
      if (repeat) clearInterval(repeat)
    }
    if (sinceFirstLit < 0) {
      effect.holdFirstFlash = () => {
        const litUntil = startedAt + Math.max(interval, this.firstFlashMs())
        if (!first || this.strobeLitUntil === null || litUntil <= this.strobeLitUntil) return
        clearTimeout(first)
        first = setTimeout(firstToggle, Math.max(0, litUntil - monotonicNowMs()))
        this.strobeLitUntil = litUntil
      }
    }
  }

  private restoreColorsAfterStrobe(_targetLights: TrackedLight[], lightIndices: number[]): void {
    for (const lightIndex of lightIndices) {
      this.strobedLights.delete(lightIndex)
      this.triggerReblend(lightIndex)
    }
  }

  private updateColorBank(color: string, newLightIndices: number[]): void {
    const currentLights = this.colorToLights.get(color) || new Set()
    for (const lightIndex of currentLights) {
      this.removeColorFromLight(lightIndex, color)
    }
    this.colorToLights.set(color, new Set())
    for (const lightIndex of newLightIndices) {
      this.addColorToLight(lightIndex, color)
      this.colorToLights.get(color)!.add(lightIndex)
    }
  }

  private addColorToLight(lightIndex: number, color: string): void {
    if (!this.lightColorState.has(lightIndex)) {
      this.lightColorState.set(lightIndex, new Set())
    }
    this.lightColorState.get(lightIndex)!.add(color)

    const existingPending = this.pendingUpdates.get(lightIndex)
    if (existingPending) {
      if (existingPending.timeout) clearTimeout(existingPending.timeout)
      existingPending.colors.add(color)
    } else {
      this.pendingUpdates.set(lightIndex, { colors: new Set([color]), timeout: null })
    }
    const timeout = setTimeout(() => {
      try {
        this.applyAccumulatedColors(lightIndex)
      } catch (err) {
        log.error(`Failed to apply accumulated colors for light ${lightIndex}:`, err)
      } finally {
        this.pendingUpdates.delete(lightIndex)
      }
    }, ACCUMULATION_DELAY_MS)
    this.pendingUpdates.get(lightIndex)!.timeout = timeout
  }

  private removeColorFromLight(lightIndex: number, color: string): void {
    if (!this.lightColorState.has(lightIndex)) return
    this.lightColorState.get(lightIndex)!.delete(color)
    const existingPending = this.pendingUpdates.get(lightIndex)
    if (existingPending) {
      if (existingPending.timeout) clearTimeout(existingPending.timeout)
      existingPending.colors.delete(color)
    } else {
      const remainingColors = new Set(Array.from(this.lightColorState.get(lightIndex)!))
      this.pendingUpdates.set(lightIndex, { colors: remainingColors, timeout: null })
    }
    const timeout = setTimeout(() => {
      try {
        this.applyAccumulatedColors(lightIndex)
      } catch (err) {
        log.error(`Failed to apply accumulated colors for light ${lightIndex}:`, err)
      } finally {
        this.pendingUpdates.delete(lightIndex)
      }
    }, ACCUMULATION_DELAY_MS)
    this.pendingUpdates.get(lightIndex)!.timeout = timeout
  }

  /**
   * A colour lands in one step. A fade starts from the colour the last frame showed, which just
   * after a strobe ends is still the flash.
   */
  private applyColorToLight(lightIndex: number, color: RGBIO): void {
    if (this.strobedLights.has(lightIndex)) return
    const lights = this.lightManager.getLights(['front', 'back'], 'all')
    if (lights && lights[lightIndex]) {
      this.sequencer.setState([lights[lightIndex]], color, 0)
    }
  }

  private turnOffLight(lightIndex: number): void {
    if (this.strobedLights.has(lightIndex)) return
    const lights = this.lightManager.getLights(['front', 'back'], 'all')
    if (lights && lights[lightIndex]) {
      const blackColor = getColor('black', 'medium')
      this.sequencer.setState([lights[lightIndex]], blackColor, 0)
    }
  }

  private applyAccumulatedColors(lightIndex: number): void {
    if (this.inputsHeld()) return
    const pendingUpdate = this.pendingUpdates.get(lightIndex)
    if (!pendingUpdate) return
    const colors = this.lightColorState.get(lightIndex) || new Set<string>()
    if (colors.size > 0) {
      this.applyColorToLight(lightIndex, this.blendColors(Array.from(colors)))
    } else {
      this.turnOffLight(lightIndex)
      this.lightColorState.delete(lightIndex)
    }
  }

  private triggerReblend(lightIndex: number): void {
    const existingPending = this.pendingUpdates.get(lightIndex)
    if (existingPending) {
      if (existingPending.timeout) clearTimeout(existingPending.timeout)
      this.pendingUpdates.delete(lightIndex)
    }
    const colors = this.lightColorState.get(lightIndex) || new Set<string>()
    this.applyColorToLight(lightIndex, this.blendColors(Array.from(colors)))
  }

  private blendColors(colors: string[]): RGBIO {
    if (colors.length === 0 || colors.includes('off')) {
      return getColor('black', 'medium')
    }
    if (colors.length === 1) {
      return getColor(this.mapStageKitColor(colors[0]), 'medium')
    }
    const colorValues = colors.map((color) => getColor(this.mapStageKitColor(color), 'medium'))
    return this.addColors(colorValues)
  }

  private mapStageKitColor(color: string): Color {
    const normalized = color.toLowerCase()
    const colorMap: Record<string, Color> = {
      red: 'red',
      blue: 'blue',
      yellow: 'yellow',
      green: 'green',
      cyan: 'cyan',
      orange: 'orange',
      purple: 'purple',
      chartreuse: 'chartreuse',
      teal: 'teal',
      violet: 'violet',
      magenta: 'magenta',
      vermilion: 'vermilion',
      amber: 'amber',
      white: 'white',
      black: 'black',
    }
    return colorMap[normalized] ?? 'black'
  }

  private addColors(colors: RGBIO[]): RGBIO {
    if (colors.length === 0) return getColor('black', 'medium')
    if (colors.length === 1) return colors[0]
    const result = { ...colors[0] }
    for (let i = 1; i < colors.length; i++) {
      const color = colors[i]
      result.red = Math.min(255, result.red + color.red)
      result.green = Math.min(255, result.green + color.green)
      result.blue = Math.min(255, result.blue + color.blue)
      result.intensity = Math.min(255, result.intensity + color.intensity)
    }
    return result
  }
}
