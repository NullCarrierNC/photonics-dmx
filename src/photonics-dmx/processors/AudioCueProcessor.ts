import {
  AudioLightingData,
  AudioConfig,
  AudioGameModeConfig,
  AudioGameModeSchedulePayload,
} from '../listeners/Audio/AudioTypes'
import { DEFAULT_AUDIO_CONFIG, DEFAULT_AUDIO_IDLE_DETECTION } from '../listeners/Audio'

import { AudioCueHandler } from '../cueHandlers/AudioCueHandler'
import { createAudioMotionCoordinator } from '../cueHandlers/audioMotionCoordinator'
import type { AudioSecondaryRuntime } from './AudioSecondaryRuntime'
import type { ChainFanout } from '../controllers/ChainFanout'
import { firstAudioLook, rollStrobeCueType } from './audioStrobeHelpers'
import { isStrobeStyle } from '../cues/interfaces/IAudioCue'
import { AudioGameModeManager } from './AudioGameModeManager'
import { AudioIdleController } from './AudioIdleController'
import { DEFAULT_STROBE_WATCHDOG_MS, StrobeWatchdog } from './strobeWatchdog'
import { AUDIO_IDLE_EFFECT_NAME, AUDIO_IDLE_LAYER } from './audioIdleConstants'
import { AudioCueType, AudioMotionCueRef, audioStrobePeriodMs } from '../cues/types/audioCueTypes'
import { AudioCueRegistry } from '../cues/registries/AudioCueRegistry'
import { getIntensityScale } from '../cues/audio/utils/bandUtils'
import { getColor } from '../helpers/dmxHelpers'
import { getEffectSingleColor } from '../effects/effectSingleColor'
import { createLogger } from '../../shared/logger'
import { monotonicNowMs } from '../../shared/time'
import type { RuntimeBroadcaster } from '../runtime/broadcaster'
const log = createLogger('AudioCueProcessor')

/**
 * Fraction of the strobe trigger threshold that energy has to fall to (or below) before a strobe
 * ends and the next rise can roll again. The gap keeps energy that hovers around the threshold
 * from counting as a stream of separate loud passages.
 */
const STROBE_RELEASE_FRACTION = 0.9

/** What an audio processor starts on, and how its motion cues hold. */
export interface AudioCueProcessorOptions {
  /** The look to start on, when it is available. */
  preferredCueType?: AudioCueType
  preferredSecondaryCueType?: AudioCueType | null
  getMotionCueMinimumHoldMs?: () => number
  /** Probability (0-100) that an automatic motion pick plays on a primary cue change. */
  getMotionCueProbabilityPercent?: () => number
}

/**
 * AudioCueProcessor - Processes audio data using cue-based system
 *
 * This processor receives audio analysis data from the renderer process (via IPC)
 * and delegates to the AudioCueHandler to execute the active audio cue.
 */
export class AudioCueProcessor {
  private config: AudioConfig
  private isActive = false
  /**
   * Chain fanout that owns the per-rig {@link AudioCueHandler} instances. Cue assignment
   * is decided once per audio frame here, then dispatched to every rig's handler so each
   * rig renders the same cue against its own light layout.
   */
  private readonly chainFanout: ChainFanout
  private currentPrimaryCueType: AudioCueType
  private currentSecondaryCueType: AudioCueType | null
  private registry: AudioCueRegistry
  private gameModeManager: AudioGameModeManager | null = null
  private strobeActive = false
  private strobeCueType: AudioCueType | null = null
  /** Whether the probability roll already ran for the current loud passage, so a failed roll does
   *  not re-evaluate every frame and strobe on most loud passages regardless of odds. */
  private strobeRolledForThisPeak = false
  /** When energy fell to the release level, while the running strobe waits out its period. */
  private strobeQuietSinceMs: number | null = null
  /** When the next strobe can roll, a period of the last strobe's speed after it ended. */
  private strobeRollAllowedAtMs = -Infinity
  private onStrobeStateChange: ((active: boolean) => void) | null = null
  /** The strobe state last reported to {@link onStrobeStateChange}. */
  private strobeShown = false
  /**
   * Releases a strobe the last loud frame left running once frames stop. Capture runs in the main
   * window, so frames stop whenever that window closes or its page stops.
   */
  private readonly strobeWatchdog = new StrobeWatchdog(DEFAULT_STROBE_WATCHDOG_MS, () =>
    this.cutStrobe(),
  )
  private onGameModeCueChange: ((cueType: AudioCueType) => void) | null = null
  private onGameModeScheduleChange: ((info: AudioGameModeSchedulePayload) => void) | null = null
  private readonly idleController = new AudioIdleController()
  private idleLookActive = false
  private idleSuppressedMotion = false
  /** Optional second consumer of the frame stream, teed the same frame as the DMX fan-out. */
  private secondaryRuntime: AudioSecondaryRuntime | null = null
  /**
   * True while the secondary runs solo and the audio lighting is suppressed. Tracked so the running
   * look is cleared once on the way in, rather than every frame.
   */
  private lightingSuppressed = false
  /** Whether the lighting is held dark for a strobe at the secondary's request. */
  private lightingMuted = false

  /** Attach or detach the secondary consumer; null restores plain lighting-only behaviour. */
  public setSecondaryRuntime(runtime: AudioSecondaryRuntime | null): void {
    this.secondaryRuntime = runtime
    this.setLightingMuted(false)
  }

  constructor(
    chainFanout: ChainFanout,
    runtimeBroadcaster: RuntimeBroadcaster,
    audioConfig: AudioConfig,
    {
      preferredCueType,
      preferredSecondaryCueType = null,
      getMotionCueMinimumHoldMs,
      getMotionCueProbabilityPercent,
    }: AudioCueProcessorOptions = {},
  ) {
    this.chainFanout = chainFanout
    this.config = this.mergeAudioConfig(audioConfig)
    this.registry = AudioCueRegistry.getInstance()
    this.currentPrimaryCueType = this.selectActiveCueType(preferredCueType)
    this.currentSecondaryCueType = preferredSecondaryCueType
    // One handler per chain, sharing one motion decision so every rig runs the same motion cue.
    const motionCoordinator = createAudioMotionCoordinator({
      getMotionCueMinimumHoldMs,
      getMotionCueProbabilityPercent,
      runtimeBroadcaster,
    })
    for (const chain of this.chainFanout.getChains()) {
      chain.audioCueHandler?.destroy()
      chain.audioCueHandler = new AudioCueHandler(chain.dmxLightManager, chain.sequencer, {
        motionCoordinator,
        strobeState: this.chainFanout.strobeState,
      })
    }
    this.chainFanout.audioSyncSlots({
      primary: this.currentPrimaryCueType,
      secondary: this.currentSecondaryCueType,
    })
  }

  private mergeAudioConfig(patch: AudioConfig): AudioConfig {
    return {
      ...DEFAULT_AUDIO_CONFIG,
      ...patch,
      idleDetection: {
        ...DEFAULT_AUDIO_IDLE_DETECTION,
        ...patch.idleDetection,
      },
    }
  }

  public setMotionEnabled(enabled: boolean): void {
    this.chainFanout.audioSetMotionEnabled(enabled)
  }

  public setManualMotionRef(ref: AudioMotionCueRef | null): void {
    this.chainFanout.audioSetManualMotionRef(ref)
  }

  /**
   * Start processing audio data
   */
  public start(): void {
    if (this.isActive) {
      log.warn('AudioCueProcessor: Already active')
      return
    }
    this.isActive = true
    this.strobeWatchdog.start()
    this.registry.onMotionSongStart()
    log.info(
      'AudioCueProcessor: Started with primary:',
      this.currentPrimaryCueType,
      'secondary:',
      this.currentSecondaryCueType,
    )
  }

  /**
   * Stop processing audio data
   */
  public stop(): void {
    if (!this.isActive) return

    this.tearDownIdleState()
    this.isActive = false
    this.strobeWatchdog.stop()
    this.lightingSuppressed = false
    this.setLightingMuted(false)
    this.releaseStrobe()
    this.chainFanout.audioStop()
    this.registry.onMotionSongEnd()

    // audioStop clears each cue's own effects, whatever layer it authored them on. The band-layer
    // sweep stays as a backstop for effects left by a cue that was replaced without stopping.
    for (let layer = 0; layer < 8; layer++) {
      this.chainFanout.audioRemoveEffectByLayer(layer, true)
    }

    log.info('AudioCueProcessor: Stopped')
  }

  /**
   * Update configuration
   */
  public updateConfig(config: AudioConfig): void {
    this.config = this.mergeAudioConfig(config)
    log.info('AudioCueProcessor: Configuration updated')
  }

  private lastBeatTimestamp = 0

  /** Runs one audio frame from the renderer and raises its beat once its cues are dispatched. */
  public processAudioData(data: AudioLightingData): void {
    if (!this.isActive || this.chainFanout.inputsHeld()) return
    this.strobeWatchdog.packetSeen()

    const now = monotonicNowMs()
    const beat = data.beatDetected && now - this.lastBeatTimestamp >= 100
    if (beat) this.lastBeatTimestamp = now
    this.dispatchFrame(data, now)
    // After the cues, so a transition they submit to wait for this frame's beat starts on it.
    if (beat) this.chainFanout.audioOnBeat()
  }

  private dispatchFrame(data: AudioLightingData, now: number): void {
    const processedData =
      this.config.linearResponse === false ? this.applyDiscreteResponse(data) : data

    const gameModeActive = this.gameModeManager != null
    // Idle compares the level as measured, whatever response curve the cues draw with.
    const idleTransition = this.idleController.update({
      overallLevel: data.overallLevel,
      gameModeActive,
      nowMs: now,
      config: this.config.idleDetection,
    })
    if (idleTransition === 'enter') {
      this.releaseStrobe()
      this.applyIdleLook()
      this.secondaryRuntime?.blank()
      // Drop any solo suppression so lighting resumes cleanly when the audio comes back.
      this.lightingSuppressed = false
      this.setLightingMuted(false)
    }
    if (idleTransition === 'exit') {
      this.clearIdleLook()
    }

    if (this.idleController.getState() === 'idle') {
      return
    }

    if (this.gameModeManager) {
      this.gameModeManager.processFrame(processedData)
    }

    const primary = this.gameModeManager
      ? this.gameModeManager.getActivePrimaryCue()
      : this.currentPrimaryCueType
    const baseSecondary = this.gameModeManager ? null : this.currentSecondaryCueType

    this.evaluateStrobe(processedData, now)
    this.strobeWatchdog.setStrobeRunning(this.strobeActive)
    const strobe = this.strobeActive && this.strobeCueType ? this.strobeCueType : null

    // Tee the same frame to the secondary consumer, following the same primary (manual pick or Game
    // Mode rotation) and strobe cue types the lighting side runs.
    this.secondaryRuntime?.handleFrame(
      {
        audioData: processedData,
        config: this.config,
        enabledBandCount: this.config.bands.length,
        timestamp: Date.now(),
        executionCount: 0,
      },
      primary,
      strobe,
    )

    this.setLightingMuted(
      strobe !== null && (this.secondaryRuntime?.shouldMuteLightingForStrobe?.() ?? false),
    )

    // When the secondary's look wants to run solo, clear the running lighting once and hold the
    // look back until the decision flips. The strobe slot is dispatched either way.
    const suppress = this.secondaryRuntime?.getLastDispatchDecision().suppress ?? false
    if (suppress && !this.lightingSuppressed) {
      this.suppressLighting()
    }
    this.lightingSuppressed = suppress

    void this.chainFanout.audioHandleData(
      processedData,
      this.config,
      {
        primary: suppress ? '' : primary,
        secondary: suppress ? null : baseSecondary,
        strobe: this.getLightingStrobeCueType(),
        gameModeActive,
      },
      this.config.bands.length,
    )
    this.reportStrobeState()
  }

  /**
   * Reports the strobe as firing while the strobe this processor raised holds a rig's strobe slot,
   * which it does not while Strobes Disabled refuses it.
   */
  private reportStrobeState(): void {
    const firing = this.strobeActive && this.chainFanout.audioHoldsStrobe()
    if (firing === this.strobeShown) return
    this.strobeShown = firing
    this.onStrobeStateChange?.(firing)
  }

  /** Hold or release the occluding overlay on every rig, skipping the call when nothing changes. */
  private setLightingMuted(on: boolean): void {
    if (this.lightingMuted === on) return
    this.lightingMuted = on
    this.chainFanout.muteLighting(on)
  }

  /**
   * Blank the running audio look so a solo secondary plays over dark lights.
   *
   * Clearing the current cue is enough and is the right scope: each cue takes its own effects off
   * whatever layers it authored (bundled libraries reach layers 120 and 200), where a fixed
   * band-layer sweep would both miss those and clobber a concurrent game look on layers 0-7.
   */
  private suppressLighting(): void {
    this.chainFanout.audioClearCurrentCue()
  }

  /**
   * Check if processor is active
   */
  public isProcessing(): boolean {
    return this.isActive
  }

  /**
   * Shutdown and cleanup
   */
  public shutdown(): void {
    this.disableGameMode()
    this.stop()
    this.chainFanout.audioDestroy()
    log.info('AudioCueProcessor: Shutdown complete')
  }

  /**
   * Enables Game Mode: automatic primary cue cycling (managed by AudioGameModeManager).
   */
  public enableGameMode(config: AudioGameModeConfig): void {
    this.disableGameMode()
    this.idleController.reset()
    this.gameModeManager = new AudioGameModeManager(config)
    this.gameModeManager.setOnCueSwitch((cueType) => {
      this.onGameModeCueChange?.(cueType)
    })
    this.gameModeManager.setOnScheduleChange((info) => {
      this.onGameModeScheduleChange?.(info)
    })
    this.gameModeManager.start()
    this.chainFanout.audioSyncSlots({
      primary: this.gameModeManager.getActivePrimaryCue(),
      gameModeActive: true,
    })
    log.info('AudioCueProcessor: Game Mode enabled')
  }

  /**
   * Disables Game Mode and restores manual primary/secondary cue slots.
   */
  public disableGameMode(): void {
    if (!this.gameModeManager) {
      return
    }
    this.tearDownIdleState()
    this.gameModeManager.stop()
    this.gameModeManager.setOnCueSwitch(null)
    this.gameModeManager.setOnScheduleChange(null)
    this.gameModeManager = null
    this.chainFanout.audioSyncSlots({
      primary: this.currentPrimaryCueType,
      secondary: this.currentSecondaryCueType,
      strobe: this.getLightingStrobeCueType(),
    })
    log.info('AudioCueProcessor: Game Mode disabled')
  }

  public updateGameModeConfig(config: AudioGameModeConfig): void {
    this.gameModeManager?.updateConfig(config)
  }

  public isGameModeEnabled(): boolean {
    return this.gameModeManager != null
  }

  /**
   * Manual primary cue (preferences / manual mode); not the running Game Mode cue.
   */
  public getManualPrimaryCueType(): AudioCueType {
    return this.currentPrimaryCueType
  }

  /**
   * Re-evaluate which cue type should be active based on enabled audio cue groups
   */
  public refreshCueSelection(): void {
    if (this.gameModeManager) {
      // Re-validate the running Game Mode cue rather than restarting it: an incidental refresh
      // (cue-group toggle, cue hot-reload) must not re-roll the cue and reset its dwell timer.
      this.gameModeManager.ensureValidPrimary()
      this.chainFanout.audioSyncSlots({
        primary: this.gameModeManager.getActivePrimaryCue(),
        gameModeActive: true,
      })
      return
    }

    const selected = this.selectActiveCueType(this.currentPrimaryCueType)
    if (selected !== this.currentPrimaryCueType) {
      log.info(
        `AudioCueProcessor: Switching primary cue from ${this.currentPrimaryCueType} to ${selected}`,
      )
      this.currentPrimaryCueType = selected
    }
    if (
      this.currentSecondaryCueType &&
      !this.registry.getCueImplementation(this.currentSecondaryCueType)
    ) {
      log.info(`AudioCueProcessor: Clearing unavailable secondary ${this.currentSecondaryCueType}`)
      this.currentSecondaryCueType = null
    }
    this.chainFanout.audioSyncSlots({
      primary: this.currentPrimaryCueType,
      secondary: this.currentSecondaryCueType,
      strobe: this.getLightingStrobeCueType(),
    })
  }

  /**
   * Force the primary cue type when it is available and is a look
   */
  public setActiveCueType(cueType: AudioCueType): boolean {
    const cue = this.registry.getCueImplementation(cueType)
    if (!cue) {
      log.warn(`AudioCueProcessor: Requested cue ${cueType} is not available in enabled groups`)
      return false
    }
    if (isStrobeStyle(cue)) {
      log.warn(`AudioCueProcessor: Requested cue ${cueType} is a strobe cue`)
      return false
    }

    if (this.currentPrimaryCueType !== cueType) {
      this.currentPrimaryCueType = cueType
      if (!this.gameModeManager) {
        this.chainFanout.audioSyncSlots({
          primary: this.currentPrimaryCueType,
          secondary: this.currentSecondaryCueType,
          strobe: this.getLightingStrobeCueType(),
        })
        log.info(`AudioCueProcessor: Active primary cue set to ${cueType}`)
      }
    }
    return true
  }

  /**
   * Optional overlay; null clears the secondary slot (strobe slot is unchanged).
   * The overlay is a look, so it refuses a strobe cue.
   */
  public setActiveSecondaryCueType(cueType: AudioCueType | null): boolean {
    if (cueType && isStrobeStyle(this.registry.getCueImplementation(cueType))) {
      log.warn(`AudioCueProcessor: Requested secondary cue ${cueType} is a strobe cue`)
      return false
    }
    if (this.gameModeManager) {
      this.currentSecondaryCueType = cueType
      return true
    }
    if (cueType == null || cueType === '') {
      if (this.currentSecondaryCueType != null) {
        this.currentSecondaryCueType = null
        this.chainFanout.audioSyncSlots({
          primary: this.currentPrimaryCueType,
          strobe: this.getLightingStrobeCueType(),
        })
      }
      return true
    }
    const cue = this.registry.getCueImplementation(cueType)
    if (!cue) {
      log.warn(
        `AudioCueProcessor: Requested secondary cue ${cueType} is not available in enabled groups`,
      )
      return false
    }
    if (this.currentSecondaryCueType !== cueType) {
      this.currentSecondaryCueType = cueType
      this.chainFanout.audioSyncSlots({
        primary: this.currentPrimaryCueType,
        secondary: this.currentSecondaryCueType,
        strobe: this.getLightingStrobeCueType(),
      })
      log.info(`AudioCueProcessor: Active secondary cue set to ${cueType}`)
    }
    return true
  }

  /**
   * Primary cue type being executed (base look)
   */
  public getCurrentCueType(): AudioCueType {
    if (this.gameModeManager) {
      return this.gameModeManager.getActivePrimaryCue()
    }
    return this.currentPrimaryCueType
  }

  public getSecondaryCueType(): AudioCueType | null {
    if (this.gameModeManager) {
      return null
    }
    return this.currentSecondaryCueType
  }

  /**
   * Manual secondary overlay cue (not strobes). Null in Game Mode.
   */
  public getEffectiveSecondaryCueType(): AudioCueType | null {
    if (this.gameModeManager) {
      return null
    }
    return this.currentSecondaryCueType
  }

  /**
   * Energy-triggered strobe cue type when strobing; null otherwise.
   */
  public getEffectiveStrobeCueType(): AudioCueType | null {
    if (this.strobeActive && this.strobeCueType) {
      return this.strobeCueType
    }
    return null
  }

  /** Drop the strobe the watchdog found running with no frames behind it, and free its slot. */
  private cutStrobe(): void {
    log.warn('AudioCueProcessor: strobe outlived its audio frames, cutting it.')
    this.setLightingMuted(false)
    this.releaseStrobe()
  }

  /**
   * End the running strobe and free the chains' strobe slots. The slots are left alone once
   * processing has stopped, because audioStop clears every slot on the way out.
   */
  private releaseStrobe(): void {
    const wasActive = this.strobeActive
    this.endStrobe(monotonicNowMs())
    this.strobeWatchdog.setStrobeRunning(false)
    this.reportStrobeState()
    if (!wasActive || !this.isActive) return
    this.chainFanout.audioSyncSlots({
      primary: this.getCurrentCueType(),
      secondary: this.getEffectiveSecondaryCueType(),
      gameModeActive: this.gameModeManager != null,
    })
  }

  /** The running strobe, unless the secondary holds it back from the lighting. */
  private getLightingStrobeCueType(): AudioCueType | null {
    if (!this.strobeActive || !this.strobeCueType) return null
    const lightingPlays = this.secondaryRuntime?.shouldPlayLightingStrobe?.() ?? true
    return lightingPlays ? this.strobeCueType : null
  }

  public setOnStrobeStateChange(cb: ((active: boolean) => void) | null): void {
    this.onStrobeStateChange = cb
  }

  public setOnGameModeCueChange(cb: ((cueType: AudioCueType) => void) | null): void {
    this.onGameModeCueChange = cb
  }

  public setOnGameModeScheduleChange(
    cb: ((info: AudioGameModeSchedulePayload) => void) | null,
  ): void {
    this.onGameModeScheduleChange = cb
  }

  /**
   * The preferred cue when it is available and is a look, otherwise the first look on offer
   */
  private selectActiveCueType(preferredCueType?: AudioCueType): AudioCueType {
    if (preferredCueType) {
      const preferred = this.registry.getCueImplementation(preferredCueType)
      if (preferred && !isStrobeStyle(preferred)) {
        return preferredCueType
      }
    }
    return firstAudioLook(this.registry)
  }

  private applyDiscreteResponse(audioData: AudioLightingData): AudioLightingData {
    const mapValue = (value: number) => getIntensityScale(value, false)
    return {
      ...audioData,
      overallLevel: mapValue(audioData.overallLevel),
      energy: mapValue(audioData.energy),
    }
  }

  private tearDownIdleState(): void {
    this.clearIdleLook()
    this.idleController.reset()
  }

  private applyIdleLook(): void {
    if (this.idleLookActive) {
      return
    }
    this.idleSuppressedMotion = this.chainFanout.audioIsMotionLayerEnabled()
    if (this.idleSuppressedMotion) {
      this.chainFanout.audioSetMotionEnabled(false)
    }
    const { idleColor, idleBrightness } = this.config.idleDetection
    const color = getColor(idleColor, idleBrightness)
    // Build the idle effect per chain against that chain's own light layout so each rig
    // sees the same look scaled to its own lights.
    for (const chain of this.chainFanout.getChains()) {
      const lights = chain.dmxLightManager.getLights(['front', 'back'], ['all'])
      if (!lights.length) continue
      const effect = getEffectSingleColor({
        color,
        duration: 400,
        lights,
        layer: AUDIO_IDLE_LAYER,
      })
      // The idle look takes over the rig, so a blackout the last cue left fading ends here.
      chain.sequencer.cancelBlackout()
      chain.sequencer.setEffect(AUDIO_IDLE_EFFECT_NAME, effect, true)
    }
    this.idleLookActive = true
  }

  private clearIdleLook(): void {
    const hadIdle = this.idleLookActive || this.idleSuppressedMotion
    if (this.idleLookActive) {
      for (const chain of this.chainFanout.getChains()) {
        chain.sequencer.removeEffect(AUDIO_IDLE_EFFECT_NAME, AUDIO_IDLE_LAYER)
      }
      this.idleLookActive = false
    }
    if (this.idleSuppressedMotion) {
      this.chainFanout.audioSetMotionEnabled(true)
      this.idleSuppressedMotion = false
    }
    if (hadIdle) {
      this.chainFanout.audioResetMotionTracking()
    }
  }

  /**
   * Ends the strobe at once and holds back the next roll for one period of the ended strobe's
   * speed, so its last flash and the next strobe's first one are at least a period apart.
   */
  private endStrobe(nowMs: number): void {
    if (this.strobeActive && this.strobeCueType) {
      this.strobeRollAllowedAtMs = nowMs + audioStrobePeriodMs(this.strobeCueType)
    }
    this.strobeActive = false
    this.strobeCueType = null
    this.strobeRolledForThisPeak = false
    this.strobeQuietSinceMs = null
  }

  /**
   * Rolls a strobe as energy rises over the trigger threshold and ends it once energy has stayed at
   * the release level for one period of its speed. Energy pulsing around the threshold faster than
   * that keeps one strobe at its rolled speed.
   */
  private evaluateStrobe(audioData: AudioLightingData, nowMs: number): void {
    if (!this.config.strobeEnabled) {
      this.endStrobe(nowMs)
      return
    }

    const energy = audioData.energy
    const threshold = this.config.strobeTriggerThreshold
    const above = energy > threshold
    const released = energy <= threshold * STROBE_RELEASE_FRACTION

    if (above) {
      this.strobeQuietSinceMs = null
      // Roll once per loud passage, not once per frame, or a low probability still strobes on
      // almost every loud passage instead of the configured fraction of them.
      if (
        !this.strobeActive &&
        !this.strobeRolledForThisPeak &&
        nowMs >= this.strobeRollAllowedAtMs
      ) {
        this.strobeRolledForThisPeak = true
        const chosen = rollStrobeCueType(this.registry, this.config.strobeProbability)
        if (chosen) {
          this.strobeCueType = chosen
          this.strobeActive = true
        }
      }
      return
    }
    if (!released && this.strobeQuietSinceMs === null) return
    this.strobeQuietSinceMs ??= nowMs
    const holdMs =
      this.strobeActive && this.strobeCueType ? audioStrobePeriodMs(this.strobeCueType) : 0
    if (nowMs - this.strobeQuietSinceMs >= holdMs) {
      this.endStrobe(nowMs)
    }
  }
}
