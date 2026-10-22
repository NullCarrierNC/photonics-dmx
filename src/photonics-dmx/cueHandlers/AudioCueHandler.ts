import { EventEmitter } from 'events'
import { AudioLightingData, AudioConfig } from '../listeners/Audio/AudioTypes'
import {
  AudioCueData,
  AudioCueType,
  AudioMotionCueRef,
  audioCueTypeToStrobeSlot,
} from '../cues/types/audioCueTypes'
import { IAudioCue, isStrobeStyle } from '../cues/interfaces/IAudioCue'
import { AudioCueRegistry } from '../cues/registries/AudioCueRegistry'
import { ILightingController } from '../controllers/sequencer/interfaces'
import { DmxLightManager } from '../controllers/DmxLightManager'
import { StrobeStateManager } from '../controllers/StrobeStateManager'
import { firstFlashMs, getDmxOutputRateHz } from '../controllers/outputPacing'
import { StrobeFlashStart, StrobeStopHold } from '../controllers/strobeStopHold'
import { StrobeRefusal, stopHoldUntil, type StrobeFlash } from '../controllers/strobeStopPolicy'
import { monotonicNowMs } from '../../shared/time'
import type { MotionCueChangePayload } from '../../shared/ipc/common'
import type { MotionSelectionCoordinator } from './MotionSelectionCoordinator'
import { createAudioMotionCoordinator } from './audioMotionCoordinator'
import { createLogger } from '../../shared/logger'
const log = createLogger('AudioCueHandler')

/**
 * Stop one cue and take its effects with it. Falls back to `onStopEveryRig` for a cue that predates
 * the forced-removal hook, which keeps the old leave-them-up behaviour rather than throwing.
 */
function stopAndClear(cue: IAudioCue | null): void {
  if (!cue) return
  if (cue.stopAndClearEffects) {
    cue.stopAndClearEffects()
    return
  }
  cue.onStopEveryRig?.()
}

/** The cue each audio slot plays. A slot left out is cleared. */
export interface AudioSlotAssignment {
  /** The look. An empty string clears the primary slot. */
  primary: AudioCueType
  /** An overlay look. */
  secondary?: AudioCueType | null
  strobe?: AudioCueType | null
  /** Game Mode picks the primary, so its motion picks at once and ignores the manual ref. */
  gameModeActive?: boolean
}

export type AudioCueHandlerOptions = {
  /**
   * The audio input's motion decision, shared by every chain's handler so all rigs run the same
   * motion cue. A handler built without one decides for itself.
   */
  motionCoordinator?: MotionSelectionCoordinator<IAudioCue>
  /** The strobe slot the publisher reads, shared with the net handlers. Defaults to its own. */
  strobeState?: StrobeStateManager
}

/**
 * Handler for audio-reactive lighting cues.
 * Primary slot: base look; optional secondary slot: overlays; optional strobe slot: energy-triggered strobes.
 * All three can run concurrently; layers combine in the sequencer.
 */
export class AudioCueHandler extends EventEmitter {
  private registry: AudioCueRegistry
  private currentPrimaryCue: IAudioCue | null = null
  private currentSecondaryCue: IAudioCue | null = null
  private currentStrobeCue: IAudioCue | null = null
  /** When the running strobe cue started. */
  private strobeStartedAt = 0
  /** When the running strobe cue's latest lit flash started. */
  private readonly strobeFlash = new StrobeFlashStart()
  /** Holds a strobe's end until the flash it lands in has been shown. */
  private readonly strobeStopHold = new StrobeStopHold()
  /**
   * Strobes another strobe replaced, each with the hold that ends it once the flash it was showing
   * has been shown, when that flash started and how long it faded in.
   */
  private readonly retiringStrobes = new Map<
    IAudioCue,
    { hold: StrobeStopHold; flashedAt: number; fadeInMs: number }
  >()
  /** The strobe Strobes Disabled kept off, which a frame with no strobe also lets go. */
  private readonly refusal = new StrobeRefusal<IAudioCue>()
  private readonly motionCoordinator: MotionSelectionCoordinator<IAudioCue>
  private readonly strobeState: StrobeStateManager
  /** The motion cue this chain last applied, so a change to nothing homes its heads once. */
  private appliedMotionCue: IAudioCue | null = null
  private executionCount = 0
  private readonly unsubscribeMotionWipe: () => void
  private readonly unsubscribeStrobeGate: () => void
  private readonly unsubscribeEffectApplied: () => void

  constructor(
    private lightManager: DmxLightManager,
    private sequencer: ILightingController,
    options?: AudioCueHandlerOptions,
  ) {
    super()
    this.registry = AudioCueRegistry.getInstance()
    this.motionCoordinator = options?.motionCoordinator ?? createAudioMotionCoordinator()
    this.strobeState = options?.strobeState ?? new StrobeStateManager()
    this.unsubscribeMotionWipe = this.sequencer.onMotionPatternsCleared(() => {
      this.onMotionPatternsWiped()
    })
    this.unsubscribeStrobeGate = this.strobeState.onOutputDisabled(() => this.refuseRunningStrobe())
    this.unsubscribeEffectApplied = this.sequencer.onEffectApplied((effect) => {
      const strobe = this.currentStrobeCue
      if (!strobe || effect.source !== strobe.id) return
      this.strobeFlash.submittedWithFade(effect)
    })
  }

  /** Stops the running strobe as a frame with no strobe does, and keeps it off. */
  private refuseRunningStrobe(): void {
    this.endRetiringStrobes((cue) => cue.onStop?.(this.sequencer))
    const running = this.currentStrobeCue
    if (!running) return
    this.stopStrobe()
    this.refusal.refuse(running)
  }

  /** This chain's sequencer dropped its motion patterns without a pick asking it to. */
  private onMotionPatternsWiped(): void {
    if (!this.appliedMotionCue) {
      return
    }
    this.appliedMotionCue = null
    this.motionCoordinator.notifyExternalWipe()
  }

  public isMotionLayerEnabled(): boolean {
    return this.motionCoordinator.isMotionEnabled()
  }

  /** Clears motion min-hold timing so the next primary change can re-pick motion immediately. */
  public resetMotionTracking(): void {
    this.motionCoordinator.resetTracking()
  }

  public setMotionEnabled(enabled: boolean): void {
    this.motionCoordinator.setMotionEnabled(enabled)
  }

  public setManualMotionRef(ref: AudioMotionCueRef | null): void {
    this.motionCoordinator.setManualMotionRef(ref)
  }

  /**
   * Handle audio data by executing active primary, optional secondary overlay, and optional strobe cues.
   * @param dispatchToken One object per fan-out call, shared by every chain so they apply the same
   *   motion decision. A direct caller leaves it out and gets a decision of its own.
   */
  public async handleAudioData(
    audioData: AudioLightingData,
    config: AudioConfig,
    slots: AudioSlotAssignment,
    enabledBandCount: number,
    dispatchToken: object = {},
  ): Promise<void> {
    this.assignSlots(slots, dispatchToken)

    this.executionCount++

    const cueData: AudioCueData = {
      audioData,
      config,
      enabledBandCount,
      timestamp: Date.now(),
      executionCount: this.executionCount,
    }

    // Every slot's cue runs up to its first await before this yields, so a beat raised once the
    // frame is dispatched reaches whatever each cue submitted to wait for it.
    const cues = new Set<IAudioCue>()
    for (const cue of [
      this.currentPrimaryCue,
      this.currentSecondaryCue,
      this.currentStrobeCue,
      this.appliedMotionCue,
    ]) {
      if (cue) cues.add(cue)
    }
    const runs = [...cues].map(async (cue) =>
      cue.execute(cueData, this.sequencer, this.lightManager),
    )
    // The frame's beat draws a strobe step submitted to wait for it.
    if (audioData.beatDetected) this.strobeFlash.event('beat')
    for (const run of await Promise.allSettled(runs)) {
      if (run.status === 'rejected') throw run.reason
    }
  }

  /** The motion cue the audio input runs, as the renderer should show it. */
  public getRunningMotionCue(): MotionCueChangePayload {
    return this.motionCoordinator.getRunningMotionRef()
  }

  private assignPrimarySlot(cueType: AudioCueType): void {
    if (!cueType) {
      if (this.currentPrimaryCue) {
        this.currentPrimaryCue.onStop?.(this.sequencer)
        this.currentPrimaryCue = null
      }
      return
    }

    // A strobe-style cue plays in the strobe slot alone, where Strobes Disabled governs it.
    const cue = this.registry.getCueImplementation(cueType)
    if (!cue || isStrobeStyle(cue)) {
      if (!cue) log.warn(`Audio cue not found: ${cueType}`)
      if (this.currentPrimaryCue) {
        this.currentPrimaryCue.onStop?.(this.sequencer)
        this.currentPrimaryCue = null
      }
      return
    }

    if (this.currentPrimaryCue !== cue) {
      this.currentPrimaryCue?.onStop?.(this.sequencer)
      this.currentPrimaryCue = cue
    }
  }

  /**
   * Apply slot assignments immediately (e.g. after config changes) without waiting for the next audio frame.
   */
  public syncSlots(slots: AudioSlotAssignment, dispatchToken: object = {}): void {
    this.assignSlots(slots, dispatchToken)
  }

  private assignSlots(
    { primary, secondary = null, strobe = null, gameModeActive = false }: AudioSlotAssignment,
    dispatchToken: object,
  ): void {
    this.assignPrimarySlot(primary)
    this.assignSecondarySlot(secondary)
    this.assignStrobeSlot(strobe)
    this.syncMotionWithPrimary(primary, gameModeActive, dispatchToken)
  }

  /**
   * Bring this chain's motion cue in line with the shared decision. A change of primary cue picks
   * again once the current motion has held for the minimum time, and in game mode picks at once and
   * ignores the manual ref. With no primary cue, or motion off, the motion cue stops.
   */
  private syncMotionWithPrimary(
    primaryCueType: AudioCueType,
    gameModeActive: boolean,
    dispatchToken: object,
  ): void {
    const cueKey = this.currentPrimaryCue ? primaryCueType : ''
    if (!this.motionCoordinator.isMotionEnabled() || !this.currentPrimaryCue) {
      this.motionCoordinator.clear(dispatchToken, cueKey)
    } else {
      this.motionCoordinator.select(dispatchToken, {
        cueKey,
        bypassMinHold: gameModeActive,
        ignoreManualRef: gameModeActive,
        pickAfterHold: true,
      })
    }
    this.applyMotionCue(this.motionCoordinator.getCurrent())
  }

  /**
   * Record which motion cue this chain runs. A change to a cue cancels a pending pan/tilt clear so
   * the new motion is not homed on its first frame. A change to nothing homes this chain's heads.
   */
  private applyMotionCue(motionCue: IAudioCue | null): void {
    if (motionCue === this.appliedMotionCue) {
      return
    }
    if (motionCue) {
      this.sequencer.cancelPanTiltClear()
    } else {
      this.sequencer.schedulePanTiltClear()
    }
    this.appliedMotionCue = motionCue
  }

  private assignSecondarySlot(cueType: AudioCueType | null): void {
    if (cueType == null || cueType === '') {
      if (this.currentSecondaryCue) {
        this.currentSecondaryCue.onStop?.(this.sequencer)
        this.currentSecondaryCue = null
      }
      return
    }

    const cue = this.registry.getCueImplementation(cueType)
    if (!cue || isStrobeStyle(cue)) {
      if (!cue) log.warn(`Audio cue not found: ${cueType}`)
      // Clear the existing overlay when the requested cue is unavailable, matching
      // assignPrimarySlot — otherwise a stale secondary keeps running indefinitely.
      if (this.currentSecondaryCue) {
        this.currentSecondaryCue.onStop?.(this.sequencer)
        this.currentSecondaryCue = null
      }
      return
    }

    if (this.currentSecondaryCue !== cue) {
      this.currentSecondaryCue?.onStop?.(this.sequencer)
      this.currentSecondaryCue = cue
    }
  }

  private assignStrobeSlot(cueType: AudioCueType | null): void {
    if (cueType == null || cueType === '') {
      this.stopStrobeAfterFlash()
      return
    }

    const cue = this.registry.getCueImplementation(cueType)
    if (!cue) {
      log.warn(`Audio cue not found: ${cueType}`)
      // Clear the running strobe when the requested cue is unavailable (mirror the null branch and
      // assignSecondarySlot) — otherwise a stale strobe keeps running with the strobe manager active.
      this.stopStrobe()
      return
    }

    if (!this.refusal.allows(cue, this.strobeState.isOutputEnabled())) return

    // A strobe back on before its end landed carries on as it was.
    this.strobeStopHold.cancel()
    if (this.currentStrobeCue !== cue) {
      this.retireStrobe(this.currentStrobeCue, this.strobeFlash.startedAt)
      const retiring = this.retiringStrobes.get(cue)
      retiring?.hold.cancel()
      this.retiringStrobes.delete(cue)
      this.currentStrobeCue = cue
      this.strobeStartedAt = monotonicNowMs()
      this.strobeFlash.resetWithFade(retiring?.flashedAt ?? null, retiring?.fadeInMs ?? 0)
    }
    this.strobeState.setActive(audioCueTypeToStrobeSlot(cueType), 'audio', this)
  }

  /**
   * Ends a strobe another one replaced once the flash it is showing has been shown, as a frame with
   * no strobe ends it. Its graph stops at once, so it raises nothing over its replacement, and a
   * pick of it before then starts it afresh. A strobe that has lit nothing stops at once. The
   * retire and the stop act on this rig's run of the cue alone.
   */
  private retireStrobe(cue: IAudioCue | null, flashedAt: number | null): void {
    if (!cue) return
    if (flashedAt === null) {
      cue.onStop?.(this.sequencer)
      return
    }
    cue.retire?.(this.sequencer)
    const hold = new StrobeStopHold()
    const fadeInMs = this.strobeFlash.fadeInMs()
    this.retiringStrobes.set(cue, { hold, flashedAt, fadeInMs })
    const until = stopHoldUntil(flashedAt, { litAt: flashedAt, fadeInMs }, this.flashHoldMs())
    hold.stopAfter(until, 0, () => {
      this.retiringStrobes.delete(cue)
      cue.onStop?.(this.sequencer)
    })
  }

  /** Ends every replaced strobe still showing its first flash at once, with `stop`. */
  private endRetiringStrobes(stop: (cue: IAudioCue) => void): void {
    for (const [cue, { hold }] of [...this.retiringStrobes]) {
      hold.cancel()
      stop(cue)
    }
    this.retiringStrobes.clear()
  }

  /**
   * The first flash hold, {@link firstFlashMs}. A stop and a retire count it from when the flash
   * reaches its level, after its fade-in.
   */
  private flashHoldMs(): number {
    return firstFlashMs(this.sequencer.getFrameIntervalMs(), getDmxOutputRateHz())
  }

  /** Stops the strobe as a frame with no strobe asks, once the flash it shows has been shown. */
  private stopStrobeAfterFlash(): void {
    if (!this.currentStrobeCue) {
      this.stopStrobe()
      return
    }
    this.strobeStopHold.stopAfterFlash(
      () => stopHoldUntil(this.strobeStartedAt, this.shownFlash(), this.flashHoldMs()),
      () => this.strobeFlash.startedAt,
      () => this.stopStrobe(),
    )
  }

  /** The flash the running strobe shows, or null while it has lit nothing. */
  private shownFlash(): StrobeFlash | null {
    const litAt = this.strobeFlash.startedAt
    return litAt === null ? null : { litAt, fadeInMs: this.strobeFlash.fadeInMs() }
  }

  /** Whether a strobe cue holds this rig's strobe slot. */
  public holdsStrobe(): boolean {
    return this.currentStrobeCue !== null
  }

  /** Stops the running strobe and gives up the strobe slot. The frames' next strobe runs. */
  private stopStrobe(): void {
    this.strobeStopHold.cancel()
    this.refusal.clear()
    if (!this.currentStrobeCue) return
    this.currentStrobeCue.onStop?.(this.sequencer)
    this.currentStrobeCue = null
    this.strobeState.setActive(null, 'audio', this)
  }

  /**
   * Stop all active cues
   */
  public stop(): void {
    this.clearCurrentCue()
  }

  /**
   * End the running audio look. Every slot is stopped with its effects taken off the sequencer:
   * unlike a cue change, nothing is coming to replace the look, so a primary cue's usual
   * leave-the-effects-up behaviour would strand it lit on whatever layers it authored.
   */
  public clearCurrentCue(): void {
    this.strobeStopHold.cancel()
    this.endRetiringStrobes(stopAndClear)
    stopAndClear(this.currentPrimaryCue)
    this.currentPrimaryCue = null
    stopAndClear(this.currentSecondaryCue)
    this.currentSecondaryCue = null
    if (this.currentStrobeCue) {
      stopAndClear(this.currentStrobeCue)
      this.currentStrobeCue = null
    }
    this.refusal.clear()
    // Unconditional and for every rig's claim: an interrupted audio strobe (processing stops with
    // no explicit clear) must not leave the shared StrobeStateManager stuck on a slot.
    this.strobeState.setActive(null, 'audio')
    // The motion cue is shared by every chain, and clearing it takes its effects off each one.
    this.motionCoordinator.stop(stopAndClear)
    this.motionCoordinator.resetTracking()
    this.appliedMotionCue = null
    this.executionCount = 0
  }

  /**
   * Cleanup
   */
  public destroy(): void {
    this.unsubscribeMotionWipe()
    this.unsubscribeStrobeGate()
    this.unsubscribeEffectApplied()
    this.clearCurrentCue()
  }
}
