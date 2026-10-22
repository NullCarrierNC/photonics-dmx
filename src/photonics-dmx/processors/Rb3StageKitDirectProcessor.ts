/**
 * StageKitDirectProcessor - Direct StageKit light data to DMX mapping.
 *
 * Receives StageKit events from the RB3E network listener and dispatches them to every
 * active rig's `Rb3StageKitRigProcessor`, so secondary rigs see the same gameplay
 * lighting (LED-position colour banks, strobes, blackouts) against their own light layout.
 *
 * Game state, menu animation timing, and renderer-bound `cueHandled` event emission stay
 * on this coordinator. The per-rig render machinery lives in `Rb3StageKitRigProcessor`.
 */
import { EventEmitter } from 'events'
import { StageKitConfig, DEFAULT_STAGEKIT_CONFIG } from '../listeners/RB3/StageKitTypes'
import { CueData } from '../cues/types/cueTypes'
import { Rb3MenuCueDispatch } from '../cueHandlers/Rb3MenuCueHandler'
import { Rb3StageKitRigProcessor } from './Rb3StageKitRigProcessor'
import { ChainFanout } from '../controllers/ChainFanout'
import { isRb3MenuScreen, RB3_MAIN_HUB_SCREEN, Rb3RightChannel } from '../listeners/RB3/rb3eTypes'
import type { Rb3GameStateEvent, StageKitData } from '../listeners/RB3/rb3eTypes'
import { Rb3MenuFramePump } from './rb3MenuAnimation'
import { isActiveGameplayPacket } from './rb3GameplayEvidence'
import { StrobeWatchdog } from './strobeWatchdog'
import { StrobeStopHold } from '../controllers/strobeStopHold'
import { StrobeRefusal, stopHoldUntil } from '../controllers/strobeStopPolicy'
import type { StrobeSpeedSlot } from '../cues/types/cueTypes'
import type { RGBIO } from '../types'
import { createLogger } from '../../shared/logger'
import { monotonicNowMs } from '../../shared/time'
import {
  buildInGameClearCueData,
  buildMenusCueData,
  buildStageKitCueData,
  LedBankAccumulator,
} from './rb3StageKitCueData'
const log = createLogger('Rb3StageKitDirectProcessor')

export interface Rb3StageKitDirectProcessorOptions {
  stageKitConfig?: Partial<StageKitConfig>
  /** Menu-look dispatch, which plays the RB3 menu cue while in menus. */
  cueHandler?: Rb3MenuCueDispatch | null
  /** The DMX output rate strobes slow to. */
  getOutputRateHz?: () => number
  /** RB3E has sent nothing for the strobe watchdog's window during a song. */
  onQuiet?: () => void
}

export class Rb3StageKitDirectProcessor extends EventEmitter {
  private config: StageKitConfig
  private cueHandler: Rb3MenuCueDispatch | null
  private readonly getOutputRateHz: () => number
  /** Per-rig render processors keyed by rigId. Order doesn't matter: strobes/colours
   *  run independently per rig. Built once at construction, since a rig change restarts
   *  the controllers. */
  private rigs: Map<string, Rb3StageKitRigProcessor> = new Map()

  // Bound event handler for proper cleanup
  private boundHandleStageKitEvent: ((event: StageKitData) => void) | null = null
  private boundHandleGameStateEvent: ((event: Rb3GameStateEvent) => void) | null = null
  private boundHandleScreenNameEvent:
    | ((event: { screenName: string; timestamp: number }) => void)
    | null = null
  private readonly boundPacketSeen = (): void => this.strobeWatchdog.packetSeen()

  // Game state tracking
  private _currentGameState: 'Menus' | 'InGame' | 'None' = 'None'

  // Track if we're currently in a song (using direct control)
  private _inSong: boolean = false

  // Cuts a strobe the console stopped talking about.
  private readonly strobeWatchdog: StrobeWatchdog

  // The strobe the rigs run, so a repeated packet is not a second start.
  private _currentStrobeType: StrobeSpeedSlot | null = null
  // The strobe Strobes Disabled kept off, which any stop of the strobe also lets go.
  private readonly refusal = new StrobeRefusal<StrobeSpeedSlot>()
  // When the running strobe began, which every rig takes its flash phase from.
  private _strobeStartedAt = 0
  // Holds a strobe off until the strobe's first flash has been shown.
  private readonly strobeStopHold = new StrobeStopHold()
  // Last screen RB3E reported, so a repeat of it is not a screen change.
  private lastScreenName: string | null = null
  private readonly unsubscribeStrobeGate: () => void

  // Accumulated StageKit LED bank masks (bit i = position i lit). The incoming StageKit events are
  // per-bank, so we accumulate here and emit a full `ledBanks` snapshot each frame, the same shape the
  // cue-mode processor emits. This keeps the preview a single render path (no per-packet direct mode).
  // Reset on menu/clear/off.
  private readonly ledBanks = new LedBankAccumulator()

  // Menu-look pump: no immediate first frame (the first paint lands one interval after Menus),
  // start() restarts the interval, frames gated on the Menus game state.
  private readonly menuFramePump = new Rb3MenuFramePump({
    getDispatch: () => this.cueHandler ?? null,
    isActive: () => this._currentGameState === 'Menus',
    immediateFirstFrame: false,
    restartOnStart: true,
  })

  /**
   * Builds one `Rb3StageKitRigProcessor` per active rig in the supplied `ChainFanout`.
   * Chains with fewer than 4 lights are skipped with a warning (StageKit's light mapper
   * only supports 4- or 8-light modes).
   */
  constructor(
    private chainFanout: ChainFanout,
    options: Rb3StageKitDirectProcessorOptions = {},
  ) {
    super()
    this.cueHandler = options.cueHandler ?? null
    this.getOutputRateHz = options.getOutputRateHz ?? (() => 0)
    this.config = { ...DEFAULT_STAGEKIT_CONFIG, ...options.stageKitConfig }
    this.strobeWatchdog = new StrobeWatchdog(
      this.config.strobeWatchdogMs ?? 0,
      () => {
        log.warn('StageKitDirectProcessor: strobe outlived its packets, cutting it.')
        this.clearStrobeEffects()
      },
      options.onQuiet,
    )
    this.unsubscribeStrobeGate = chainFanout.strobeState.onOutputDisabled(() =>
      this.refuseRunningStrobe(),
    )
    this.buildRigProcessors()
  }

  /**
   * Constructs one rig processor per chain. Chains whose light count is below StageKit's 4-light
   * minimum are skipped with a warning so a misconfigured rig can't break RB3 on its siblings.
   */
  private buildRigProcessors(): void {
    for (const chain of this.chainFanout.getChains()) {
      try {
        const rig = new Rb3StageKitRigProcessor(
          chain.rigId,
          chain.dmxLightManager,
          chain.sequencer,
          this.config,
          this.getOutputRateHz,
          () => this.chainFanout.inputsHeld(),
        )
        this.rigs.set(rig.rigId, rig)
      } catch (err) {
        // Most likely the chain has <4 lights. Skip it but keep the others working.
        log.warn(`Skipping StageKit rig ${chain.rigId}: ${(err as Error).message}`)
      }
    }
  }

  /**
   * Start listening for StageKit events
   * @param networkListener The network listener to listen to
   */
  public startListening(networkListener: EventEmitter): void {
    this.boundHandleStageKitEvent = this.handleStageKitEvent.bind(this)
    this.boundHandleGameStateEvent = this.handleGameStateEvent.bind(this)

    networkListener.on(
      'stagekit:data',
      this.boundHandleStageKitEvent as (event: StageKitData) => void,
    )
    networkListener.on('rb3e:gameState', this.boundHandleGameStateEvent)

    this.boundHandleScreenNameEvent = this.handleScreenNameEvent.bind(this)
    networkListener.on(
      'rb3e:screenName',
      this.boundHandleScreenNameEvent as (event: { screenName: string; timestamp: number }) => void,
    )

    networkListener.on('rb3e:packet', this.boundPacketSeen)
    this.strobeWatchdog.start()

    log.info(
      'StageKitDirectProcessor: Registered listeners for stagekit:data, rb3e:gameState, and rb3e:screenName',
    )
  }

  /**
   * Stop listening for events
   * @param networkListener The network listener to stop listening to
   */
  public stopListening(networkListener: EventEmitter): void {
    if (this.boundHandleStageKitEvent) {
      networkListener.off('stagekit:data', this.boundHandleStageKitEvent)
      this.boundHandleStageKitEvent = null
    }
    if (this.boundHandleGameStateEvent) {
      networkListener.off('rb3e:gameState', this.boundHandleGameStateEvent)
      this.boundHandleGameStateEvent = null
    }
    if (this.boundHandleScreenNameEvent) {
      networkListener.off('rb3e:screenName', this.boundHandleScreenNameEvent)
      this.boundHandleScreenNameEvent = null
    }
    networkListener.off('rb3e:packet', this.boundPacketSeen)
    this.strobeWatchdog.stop()

    log.info(
      'StageKitDirectProcessor stopped listening for stagekit:data, rb3e:gameState, and rb3e:screenName',
    )
  }

  /**
   * A menu frame, clearing the accumulated LED snapshot first because a menu has no StageKit LEDs
   * lit and the frame should carry empty banks.
   */
  private menusCueData(
    realCueData: CueData | null,
    platform: string,
    rb3ScreenNameOverride?: string,
  ): CueData {
    this.ledBanks.reset()
    return buildMenusCueData(realCueData, platform, rb3ScreenNameOverride)
  }

  private isDefaultMenuCueRunning(): boolean {
    return this._currentGameState === 'Menus' && this.menuFramePump.isRunning()
  }

  /**
   * Same Default menu path as Menus game state: cueHandled, clear direct lights, menu animation timer.
   */
  private applyDefaultMenuCueForScreenName(screenName: string): void {
    this._currentGameState = 'Menus'
    this._inSong = false
    this.emit('cueHandled', this.menusCueData(null, 'RB3E', screenName))
    this.turnOffAllRigs().catch((error) => {
      log.error(
        'StageKitDirectProcessor: Error clearing lights during screen-based Default menu cue:',
        error,
      )
    })
    this.startMenuAnimationTimer()
  }

  /**
   * A screen change releases a running strobe. RB3E screen names that map to the main menu also
   * drive the same Default menu cue as Menus game state. Either screen is skipped while that cue is
   * already active, so the menu loop is not restarted.
   */
  private handleScreenNameEvent(event: { screenName: string; timestamp: number }): void {
    if (this.chainFanout.inputsHeld()) return
    const { screenName } = event
    const changed = screenName !== this.lastScreenName
    this.lastScreenName = screenName
    if (changed && this._currentStrobeType !== null) {
      this.clearStrobeEffects()
    } else if (changed) {
      this.refusal.clear()
    }
    if (!isRb3MenuScreen(screenName)) {
      return
    }

    if (this.isDefaultMenuCueRunning()) {
      log.info(`StageKitDirectProcessor: ${screenName} skipped, Default menu cue already running`)
      return
    }

    try {
      if (screenName === RB3_MAIN_HUB_SCREEN) {
        log.info(
          'StageKitDirectProcessor: Main hub screen, applying code-based Default menu cue (rb3e:screenName)',
        )
      } else {
        log.info(
          'StageKitDirectProcessor: Song select screen, applying code-based Default menu cue (rb3e:screenName)',
        )
      }
      this.applyDefaultMenuCueForScreenName(screenName)
    } catch (error) {
      log.error('StageKitDirectProcessor: Error handling rb3e:screenName:', error)
    }
  }

  /** Handle StageKit events, dropped while the fanout holds input dispatch */
  private handleStageKitEvent(event: StageKitData): void {
    if (this.chainFanout.inputsHeld()) return
    const { positions, color, strobeEffect } = event

    if (event.rightChannel === Rb3RightChannel.DisableAll) {
      this.handleDisableAll(event)
      return
    }

    // A lost or late InGame state must not leave the song under the menu look.
    if (this._currentGameState === 'Menus' && isActiveGameplayPacket(event)) {
      log.info('StageKitDirectProcessor: Gameplay packet in Menus, leaving the menu look')
      this.exitMenuLook()
      this._currentGameState = 'InGame'
    }

    // Menu-time teardown traffic is no evidence of a song.
    if (!this._inSong && this._currentGameState !== 'Menus') {
      log.info(
        'StageKitDirectProcessor: Received StageKit event while not in song, marking as in song',
      )
      this._inSong = true
    }

    if (strobeEffect === 'off') {
      this.strobeWatchdog.setStrobeRunning(false)
      this.stopStrobeAfterFirstFlash()
    } else if (strobeEffect) {
      // A strobe back on before its stop landed carries on as it was.
      this.strobeStopHold.cancel()
      // A repeated packet names the strobe already running, so only a change of type starts one.
      if (strobeEffect !== this._currentStrobeType) {
        this.startStrobe(strobeEffect)
      }
      this.strobeWatchdog.setStrobeRunning(this._currentStrobeType !== null)
    } else if (color !== 'off') {
      this.applyLightData(positions, color)
    }
    // Fog, 0x00 and unrecognised commands carry no colour bank and leave the LEDs as they are.

    this.emit('stagekit:processed', {
      positions,
      color,
      strobeEffect,
      timestamp: Date.now(),
    })
    this.emitCueDataForStageKit(event)
  }

  /** Handle game state events, dropped while the fanout holds input dispatch */
  private handleGameStateEvent(event: Rb3GameStateEvent): void {
    if (this.chainFanout.inputsHeld()) return
    try {
      log.info('StageKitDirectProcessor: Received game state event:', event)
      const { gameState, cueData: realCueData } = event

      log.info(
        `StageKitDirectProcessor: Game state changed from ${this._currentGameState} to ${gameState}`,
      )

      const stateChanged = this._currentGameState !== gameState
      const returningToMenu = gameState === 'Menus' && this._inSong

      if (!stateChanged && !returningToMenu) {
        log.info(
          'StageKitDirectProcessor: Game state unchanged and not returning from song, skipping processing',
        )
        return
      }

      if (returningToMenu) {
        log.info('StageKitDirectProcessor: Returning to menu from song, processing transition')
      }

      const previousState = this._currentGameState
      this._currentGameState = gameState

      // Clearing the lights resets the accumulated snapshot, so defaultCueData's empty ledBanks is emitted.
      this.ledBanks.reset()
      const clearCueData: CueData =
        gameState === 'InGame'
          ? buildInGameClearCueData(realCueData, event.platform)
          : this.menusCueData(realCueData, event.platform)

      this.emit('cueHandled', clearCueData)

      if (gameState === 'InGame') {
        log.info(
          'StageKitDirectProcessor: Transitioning to InGame - clearing all lights and LED positions',
        )

        this._inSong = true
        this.turnOffAllRigs().catch((error) => {
          log.error(
            'StageKitDirectProcessor: Error clearing lights during InGame transition:',
            error,
          )
        })
        this.exitMenuLook()
      } else if (gameState === 'Menus') {
        log.info(
          'StageKitDirectProcessor: Transitioning to Menus - triggering cue handler and clearing LED positions',
        )

        this._inSong = false

        this.turnOffAllRigs().catch((error) => {
          log.error(
            'StageKitDirectProcessor: Error clearing lights during Menus transition:',
            error,
          )
        })

        this.startMenuAnimationTimer()
      }

      this.emit('gameStateChanged', {
        previousState,
        currentState: gameState,
        timestamp: event.timestamp,
      })
    } catch (error) {
      log.error('StageKitDirectProcessor: Error handling game state event:', error)
    }
  }

  // ── Per-rig fanout wrappers ──────────────────────────────────────────────────────────
  // Each wrapper iterates every active rig processor so the coordinator's event handlers
  // stay rig-agnostic. Errors on one rig don't block the others.

  private applyLightData(positions: number[], color: string): void {
    for (const rig of this.rigs.values()) {
      try {
        rig.applyLightData(positions, color)
      } catch (error) {
        log.error(`Rig ${rig.rigId}: applyLightData failed:`, error)
      }
    }
  }

  private applyStrobeEffect(strobeType: StrobeSpeedSlot): void {
    for (const rig of this.rigs.values()) {
      try {
        rig.applyStrobeEffect(strobeType, this._strobeStartedAt)
      } catch (error) {
        log.error(`Rig ${rig.rigId}: applyStrobeEffect failed:`, error)
      }
    }
  }

  /** Starts the strobe the console names, unless Strobes Disabled keeps it off. */
  private startStrobe(strobeType: StrobeSpeedSlot): void {
    if (!this.refusal.allows(strobeType, this.chainFanout.strobeState.isOutputEnabled())) return
    this.setStrobeType(strobeType)
    this.applyStrobeEffect(strobeType)
  }

  /** Stops the running strobe as a Strobe Off does, and keeps the console's strobe off. */
  private refuseRunningStrobe(): void {
    const running = this._currentStrobeType
    if (running === null) return
    this.clearStrobeEffects()
    this.refusal.refuse(running)
  }

  /**
   * Record the strobe the rigs run and put it on the shared strobe slot, which drives the hardware
   * strobe channels the way a cue-mode strobe does. Every stop passes through here with null, which
   * leaves the watchdog nothing to cut.
   */
  private setStrobeType(strobeType: StrobeSpeedSlot | null): void {
    this.strobeStopHold.cancel()
    this._currentStrobeType = strobeType
    if (strobeType === null) {
      this.strobeWatchdog.setStrobeRunning(false)
      this.refusal.clear()
    }
    if (strobeType) this._strobeStartedAt = monotonicNowMs()
    this.chainFanout.strobeState.setActive(strobeType, 'net')
  }

  /** Stops the strobe as a strobe off asks, once the flash each rig shows has been shown. */
  private stopStrobeAfterFirstFlash(): void {
    if (this._currentStrobeType === null) {
      this.clearStrobeEffects()
      return
    }
    this.strobeStopHold.stopAfterFlash(
      () => this.holdUntil(),
      () => this.latestFlash(),
      () => this.clearStrobeEffects(),
    )
  }

  /** When the last rig to finish showing its flash, or its first flash, has shown it. */
  private holdUntil(): number {
    let until = this._strobeStartedAt
    for (const rig of this.rigs.values()) {
      const litAt = rig.litSince()
      const flash = litAt === null ? null : { litAt, fadeInMs: 0, litUntil: rig.litUntil() }
      until = Math.max(until, stopHoldUntil(this._strobeStartedAt, flash, rig.firstFlashMs()))
    }
    return until
  }

  /** When the latest flash any rig shows now turned white, or null while none is white. */
  private latestFlash(): number | null {
    let latest: number | null = null
    for (const rig of this.rigs.values()) {
      const litSince = rig.litSince()
      if (litSince !== null && (latest === null || litSince > latest)) latest = litSince
    }
    return latest
  }

  private clearStrobeEffects(): void {
    this.setStrobeType(null)
    for (const rig of this.rigs.values()) {
      try {
        rig.clearStrobeEffects()
      } catch (error) {
        log.error(`Rig ${rig.rigId}: clearStrobeEffects failed:`, error)
      }
    }
  }

  private async turnOffAllRigs(): Promise<void> {
    this.setStrobeType(null)
    await Promise.allSettled(Array.from(this.rigs.values()).map((r) => r.turnOffAllLights()))
  }

  private async blackoutAllRigs(): Promise<void> {
    await Promise.allSettled(Array.from(this.rigs.values()).map((r) => r.blackoutSequencer()))
  }

  /**
   * Get current configuration
   */
  public getConfig(): StageKitConfig {
    return { ...this.config }
  }

  // ── Aggregated diagnostics (existing public surface) ─────────────────────────────────

  public getStatus(): {
    currentActiveLights: string[]
    hasActiveLights: boolean
    activeLightCount: number
    activeStrobeEffects: string[]
    hasActiveStrobeEffects: boolean
    strobedLights: number[]
  } {
    const activeLights: string[] = []
    const activeStrobeEffects: string[] = []
    const strobedLights: number[] = []
    for (const rig of this.rigs.values()) {
      const summary = rig.getActiveLightSummary()
      activeLights.push(...summary.activeLights)
      activeStrobeEffects.push(...summary.activeStrobeEffects)
      strobedLights.push(...summary.strobedLights)
    }
    return {
      currentActiveLights: activeLights,
      hasActiveLights: activeLights.length > 0,
      activeLightCount: activeLights.length,
      activeStrobeEffects,
      hasActiveStrobeEffects: activeStrobeEffects.length > 0,
      strobedLights,
    }
  }

  /**
   * Get colour blending information for a specific colour. The blend itself is
   * rig-independent (any rig will produce the same result for the same colour set),
   * so the coordinator picks any rig to compute it and returns one value.
   */
  public getColorBlendingInfo(color: string): {
    color: string
    blendedColor: RGBIO | null
    description: string
  } {
    const rig = this.rigs.values().next().value as Rb3StageKitRigProcessor | undefined
    if (!rig) {
      return { color, blendedColor: null, description: 'No active rigs' }
    }
    const blendedColor = rig.blendColorsPublic([color])
    const description = color === 'off' ? 'No colors active' : `Single color: ${color}`
    return { color, blendedColor, description }
  }

  /**
   * Public method to manually clear all lights (for testing and debugging)
   */
  public async clearAllLightsManually(): Promise<void> {
    await this.turnOffAllRigs()
  }

  private emitCueDataForStageKit(event: StageKitData): void {
    if (
      event.color === 'red' ||
      event.color === 'green' ||
      event.color === 'blue' ||
      event.color === 'yellow'
    ) {
      this.ledBanks.update(event.color, event.positions)
    }
    this.emit('cueHandled', buildStageKitCueData(event, this.ledBanks))
  }

  private handleDisableAll(event: StageKitData): void {
    this.strobeWatchdog.setStrobeRunning(false)
    this.stopStrobeAfterFirstFlash()
    this.ledBanks.reset()
    this.emit('stagekit:processed', {
      positions: event.positions,
      color: event.color,
      strobeEffect: event.strobeEffect,
      timestamp: Date.now(),
    })
    this.emit('cueHandled', buildStageKitCueData(event, this.ledBanks))
    // RB3E repeats DisableAll as end-of-song teardown traffic even after the player has already
    // backed out to Menus, where the menu pump owns the rig until its next frame repaints it.
    if (this.isDefaultMenuCueRunning()) return
    // A strobe still showing its first flash keeps its lights until its stop lands, and the colour
    // banks go dark at once around it.
    if (this._currentStrobeType !== null) {
      for (const rig of this.rigs.values()) rig.clearColorBanks()
      return
    }
    this.turnOffAllRigs().catch((error) => {
      log.error('StageKitDirectProcessor: Error handling DisableAll:', error)
    })
  }

  /**
   * Set the cue handler for menu state handling
   * @param cueHandler The cue handler instance
   */
  public setCueHandler(cueHandler: Rb3MenuCueDispatch): void {
    this.cueHandler = cueHandler
    log.info('StageKitDirectProcessor: Cue handler updated')
  }

  /**
   * Start the menu animation pump to drive the RB3E-only menu frame every 1000ms
   */
  private startMenuAnimationTimer(): void {
    log.info('StageKitDirectProcessor: Starting the menu animation pump')
    this.menuFramePump.start()
  }

  /**
   * Leave the menu look for gameplay: stop the pump, retire the menu's base and per-light layers,
   * then black out every rig. Safe to repeat.
   */
  private exitMenuLook(): void {
    this.clearMenuAnimationTimer()
    this.cueHandler?.clear()
    this.blackoutAllRigs().catch((error) => {
      log.error('StageKitDirectProcessor: Error blacking out on leaving the menu look:', error)
    })
  }

  /**
   * Stop the menu animation pump, clearing any RB3E menu-layer effects
   */
  private clearMenuAnimationTimer(): void {
    log.info('StageKitDirectProcessor: Stopping the menu animation pump')
    this.menuFramePump.stop()
  }

  /**
   * Clean up resources
   */
  public destroy(): void {
    this.unsubscribeStrobeGate()
    this.strobeStopHold.cancel()
    this.turnOffAllRigs().catch((error) => {
      log.error('StageKitDirectProcessor: Error clearing lights during destroy:', error)
    })
    this.clearMenuAnimationTimer()
    this.strobeWatchdog.stop()
    for (const rig of this.rigs.values()) {
      rig.dispose()
    }
    this.rigs.clear()
    this.removeAllListeners()
  }
}
