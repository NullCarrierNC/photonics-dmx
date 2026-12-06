import type { ResolvedMotionPatternSetting } from '../../cues/node/compiler/ActionEffectFactory'
import { Effect, RGBIO, TrackedLight } from '../../types'
import { InstrumentNoteType, DrumNoteType } from '../../cues/types/cueTypes'
import { LightTransitionController } from './LightTransitionController'
import { EffectManager } from './EffectManager'
import { EffectTransformer } from './EffectTransformer'
import { SongEventHandler } from './SongEventHandler'
import {
  ActiveMotionPattern,
  FrameContext,
  ILightingController,
  LightEffectState,
  SongEventCondition,
} from './interfaces'
import { LayerManager } from './LayerManager'
import { SystemEffectsController } from './SystemEffectsController'
import { TransitionEngine } from './TransitionEngine'
import { MotionPatternEngine } from './MotionPatternEngine'
import { HAND_OVER_LAYER, handOverEffect } from './lookHandOver'
import type { ClockSource } from './Clock'
import type { OutputPacing } from '../outputPacing'
import { monotonicNowMs } from '../../../shared/time'
import { createLogger } from '../../../shared/logger'
const log = createLogger('Sequencer')

/**
 * @class Sequencer
 * @description The main controller for the lighting system.
 *
 * This class delegates to other controllers for domain specific tasks.
 *
 * @implements ILightingController
 */
export class Sequencer implements ILightingController {
  private lightTransitionController: LightTransitionController
  private layerManager: LayerManager
  private transitionEngine: TransitionEngine
  private effectTransformer: EffectTransformer
  private effectManager: EffectManager
  private eventHandler: SongEventHandler
  private systemEffectsController: SystemEffectsController
  private motionPatternEngine: MotionPatternEngine
  private readonly motionPatternsClearedListeners = new Set<() => void>()
  private clock: ClockSource
  private frameIndex: number = 0
  private readonly handleClockTick: (deltaTime: number) => void

  /**
   * @constructor
   * @param lightTransitionController The underlying light transition controller
   * @param clock The shared Clock instance for timing synchronization
   * @param rigLabel Rig name passed to the effect manager for warning attribution
   * @param pacing The rates the rig's frames reach the wire at
   */
  constructor(
    lightTransitionController: LightTransitionController,
    clock: ClockSource,
    rigLabel = '',
    private readonly pacing: OutputPacing,
  ) {
    this.clock = clock
    this.lightTransitionController = lightTransitionController
    this.effectTransformer = new EffectTransformer()
    this.layerManager = new LayerManager(this.lightTransitionController)
    this.transitionEngine = new TransitionEngine(this.lightTransitionController, this.layerManager)
    this.systemEffectsController = new SystemEffectsController(
      this.lightTransitionController,
      this.layerManager,
      () => this.stopMotionPatterns(),
    )
    this.effectManager = new EffectManager(
      this.layerManager,
      this.transitionEngine,
      this.effectTransformer,
      this.systemEffectsController,
      rigLabel,
    )
    this.eventHandler = new SongEventHandler(this.layerManager, this.transitionEngine)
    this.motionPatternEngine = new MotionPatternEngine(this.lightTransitionController)

    // Bind frame processing to the shared clock
    this.handleClockTick = (deltaTime: number) => {
      const frameContext: FrameContext = {
        frameStartTime: monotonicNowMs(),
        deltaTime,
        frameIndex: this.frameIndex++,
      }
      this.transitionEngine.advanceFrame(frameContext)
      this.motionPatternEngine.advanceFrame(frameContext)
      this.lightTransitionController.advanceFrame(frameContext)
    }

    this.clock.onTick(this.handleClockTick)
  }

  /**
   * Adds a new effect without affecting effects on other layers.
   * If an effect with the same name is already running on a light, this is queued behind it, and
   * any earlier persistent run of the name stops looping once its current pass ends.
   * Otherwise, it will replace any effect running on the passed transition(s) layer(s).
   *
   * @param name The name of the effect
   * @param effect The effect configuration
   * @param isPersistent If true, the effect re-queues itself after completing, until a later
   *   submission of the same name is accepted
   */
  public addEffect(name: string, effect: Effect, isPersistent: boolean = false): void {
    this.effectManager.addEffect(name, effect, isPersistent)
  }

  /**
   * Per-(layer, light) replace. Cancels any active or queued effect on each
   * targeted slot and starts the new transitions immediately, easing from each
   * light's current state. Use for state-target effects like non-blocking
   * `set-position` where the latest submission must take effect now and queueing
   * the new transition behind a stale in-flight one would desynchronise motion.
   *
   * @param name The name of the effect
   * @param effect The effect configuration
   * @param isPersistent If true, the effect re-queues itself after completing, until a later
   *   submission of the same name is accepted
   * @returns True when the effect was applied, false when a gate refused it
   */
  public replaceEffect(name: string, effect: Effect, isPersistent: boolean = false): boolean {
    return this.effectManager.replaceEffect(name, effect, isPersistent)
  }

  /**
   * Per-(layer, light) replace with a completion callback. The callback held for the displaced
   * run is fired with `cancelled = true` so a blocking node waiting on it is released. It hears
   * once the replacement holds its slots, so an effect it submits from there supersedes the
   * replacement, which then plays one pass rather than looping.
   *
   * @param name The name of the effect
   * @param effect The effect configuration
   * @param onComplete Callback fired when the effect completes or is displaced
   * @param isPersistent If true, the effect re-queues itself after completing, until a later
   *   submission of the same name is accepted
   * @returns True when the effect was applied, false when a gate refused it
   */
  public replaceEffectWithCallback(
    name: string,
    effect: Effect,
    onComplete: (cancelled: boolean) => void,
    isPersistent: boolean = false,
  ): boolean {
    return this.effectManager.replaceEffectWithCallback(name, effect, onComplete, isPersistent)
  }

  /**
   * Resubmit an effect that may still be running, carrying each light's running effect of this
   * name over to it where it can. See {@link EffectManager.updateEffect}.
   */
  public updateEffect(name: string, effect: Effect): void {
    this.effectManager.updateEffect(name, effect)
  }

  /**
   * {@link updateEffect} with a completion callback. The waiter held for `name` is fired with
   * `cancelled = true` before `onComplete` takes its place.
   * @returns True when the effect was applied, false when a gate refused it
   */
  public updateEffectWithCallback(
    name: string,
    effect: Effect,
    onComplete: (cancelled: boolean) => void,
  ): boolean {
    return this.effectManager.updateEffectWithCallback(name, effect, onComplete)
  }

  /**
   * Remove a completion callback for an effect.
   *
   * @param name The name of the effect
   */
  public removeEffectCallback(name: string): void {
    this.effectManager.removeEffectCallback(name)
  }

  /**
   * Clears all running effects but those drawn over the look (see `Effect.overlay`) and starts a
   * new effect. A repeated set of the same name that targets layer 0 removes only that name's
   * layer-0 run and restarts it at once, so a re-triggered scene is not torn down each time. On any
   * other layer, a light still running the name queues this submission behind its current pass.
   *
   * @param name The name of the effect
   * @param effect The effect configuration
   * @param isPersistent If true, the effect re-queues itself after completing, until a later
   *   submission of the same name is accepted
   */
  public setEffect(name: string, effect: Effect, isPersistent: boolean = false): void {
    this.effectManager.setEffect(name, effect, isPersistent)
  }

  /**
   * Adds and effect only if it is not already running.
   * Otherwise it will be discarded.
   *
   * @param name The name of the effect
   * @param effect The effect configuration
   * @param offset How long to wait before applying this effect (in ms)
   * @param isPersistent If true, the effect re-queues itself after completing, until a later
   *   submission of the same name is accepted
   * @returns True if the effect was added, false otherwise
   */
  public addEffectUnblockedName(
    name: string,
    effect: Effect,
    isPersistent: boolean = false,
  ): boolean {
    return this.effectManager.addEffectUnblockedName(name, effect, isPersistent)
  }

  /**
   * Sets an effect only if it is not already running.
   * Otherwise it will be discarded.
   *
   * @param name The name of the effect
   * @param effect The effect configuration
   * @param offset How long to wait before applying this effect (in ms)
   * @param isPersistent If true, the effect re-queues itself after completing, until a later
   *   submission of the same name is accepted
   * @returns True if the effect was set, false otherwise
   */
  public setEffectUnblockedName(
    name: string,
    effect: Effect,
    isPersistent: boolean = false,
  ): boolean {
    return this.effectManager.setEffectUnblockedName(name, effect, isPersistent)
  }

  /**
   * Add an effect only if not already running, with completion callback.
   * @returns True when `onComplete` will be called, false when the submission was refused
   */
  public addEffectUnblockedNameWithCallback(
    name: string,
    effect: Effect,
    onComplete: (cancelled: boolean) => void,
    isPersistent: boolean = false,
  ): boolean {
    return this.effectManager.addEffectUnblockedNameWithCallback(
      name,
      effect,
      onComplete,
      isPersistent,
    )
  }

  /**
   * Set an effect only if not already running, with completion callback.
   * @returns True when `onComplete` will be called, false when the submission was refused
   */
  public setEffectUnblockedNameWithCallback(
    name: string,
    effect: Effect,
    onComplete: (cancelled: boolean) => void,
    isPersistent: boolean = false,
  ): boolean {
    return this.effectManager.setEffectUnblockedNameWithCallback(
      name,
      effect,
      onComplete,
      isPersistent,
    )
  }

  /**
   * Removes a specific effect
   * @param name The name of the effect to remove
   * @param layer The layer the effect is on
   */
  public removeEffect(name: string, layer: number): void {
    this.effectManager.removeEffect(name, layer)
  }

  /**
   * Removes all active effects and motion patterns, then tells the pattern subscribers.
   */
  public removeAllEffects(): void {
    this.motionPatternEngine.removeAllPatterns()
    this.effectManager.removeAllEffects()
    this.notifyMotionPatternsCleared()
  }

  /** Stops every motion pattern with each head held at its last aim, then tells the subscribers. */
  private stopMotionPatterns(): void {
    this.motionPatternEngine.stopAllHoldingAim()
    this.notifyMotionPatternsCleared()
  }

  private notifyMotionPatternsCleared(): void {
    for (const listener of Array.from(this.motionPatternsClearedListeners)) {
      listener()
    }
  }

  public onEffectApplied(listener: (effect: Effect, name: string) => void): () => void {
    return this.effectManager.onEffectApplied(listener)
  }

  public onSongEvent(listener: (condition: SongEventCondition) => void): () => void {
    return this.eventHandler.onEventHandled(listener)
  }

  public onMotionPatternsCleared(listener: () => void): () => void {
    this.motionPatternsClearedListeners.add(listener)
    return () => {
      this.motionPatternsClearedListeners.delete(listener)
    }
  }

  public addMotionPattern(
    name: string,
    config: ResolvedMotionPatternSetting,
    lights: TrackedLight[],
    layer: number,
    rampUpDurationMs: number,
  ): void {
    this.motionPatternEngine.addPattern({
      name,
      config,
      lights,
      layer,
      startTime: monotonicNowMs(),
      rampUpDurationMs,
    })
  }

  public removeMotionPattern(name: string): void {
    this.motionPatternEngine.removePattern(name)
  }

  public getMotionPattern(name: string): ActiveMotionPattern | undefined {
    return this.motionPatternEngine.getPattern(name)
  }

  public updateMotionPatternConfig(name: string, config: ResolvedMotionPatternSetting): void {
    this.motionPatternEngine.updatePatternConfig(name, config)
  }

  /**
   * Removes an effect from a specific layer
   * @param layer The layer from which to remove the effect
   * @param shouldRemoveTransitions Whether to remove transition data as well
   */
  public removeEffectByLayer(layer: number, shouldRemoveTransitions: boolean = false): void {
    this.effectManager.removeEffectByLayer(layer, shouldRemoveTransitions)
  }

  /**
   * Gets all active effects for a specific light across all layers
   * @param lightId The ID of the light
   * @returns A map from layer number to LightEffectState
   */
  public getActiveEffectsForLight(lightId: string): Map<number, LightEffectState> {
    return this.effectManager.getActiveEffectsForLight(lightId)
  }

  /**
   * Checks if a specific layer is free for a specific light
   * @param layer The layer number to check
   * @param lightId The ID of the light
   * @returns True if the layer is free for the light, false otherwise
   */
  public isLayerFreeForLight(layer: number, lightId: string): boolean {
    return this.effectManager.isLayerFreeForLight(layer, lightId)
  }

  /**
   * Sets the state of a group of lights to a specific colour over time.
   *
   * @param lights Array of lights to update
   * @param color Target colour to transition to
   * @param time Duration of the transition in milliseconds
   */
  public setState(lights: TrackedLight[], color: RGBIO, time: number): void {
    this.effectManager.setState(lights, color, time)
  }

  public captureLook(lights: TrackedLight[]): (fadeMs: number) => void {
    const ltc = this.lightTransitionController
    const looks = lights.map((light) => ({ light, look: ltc.lookBelow(light.id, HAND_OVER_LAYER) }))
    return (fadeMs) => {
      for (const { light, look } of looks) {
        if (look) this.addEffect(`hand-over:${light.id}`, handOverEffect(light, look, fadeMs))
      }
    }
  }

  public getFrameIntervalMs(): number {
    return this.clock.getIntervalMs()
  }

  public getOutputRateHz(): number {
    return this.pacing.outputRateHz()
  }

  public schedulePanTiltClear(): void {
    this.transitionEngine.schedulePanTiltClear()
  }

  public cancelPanTiltClear(): void {
    this.transitionEngine.cancelPanTiltClear()
  }

  /**
   * Trigger the beat event.
   */
  public onBeat(): void {
    this.eventHandler.onBeat()
  }

  /**
   * Trigger the measure event.
   */
  public onMeasure(): void {
    this.eventHandler.onMeasure()
  }

  /**
   * Trigger a keyframe event.
   */
  public onKeyframe(): void {
    this.eventHandler.onKeyframe()
  }

  /**
   * Trigger a keyframe-first event.
   */
  public onKeyframeFirst(): void {
    this.eventHandler.onKeyframeFirst()
  }

  /**
   * Trigger a keyframe-next event.
   */
  public onKeyframeNext(): void {
    this.eventHandler.onKeyframeNext()
  }

  /**
   * Trigger a keyframe-previous event.
   */
  public onKeyframePrevious(): void {
    this.eventHandler.onKeyframePrevious()
  }

  /**
   * Handle individual drum note events
   */
  public onDrumNote(noteType: DrumNoteType): void {
    this.eventHandler.onDrumNote(noteType)
  }

  /**
   * Handle individual guitar note events
   */
  public onGuitarNote(noteType: InstrumentNoteType): void {
    this.eventHandler.onGuitarNote(noteType)
  }

  /**
   * Handle individual bass note events
   */
  public onBassNote(noteType: InstrumentNoteType): void {
    this.eventHandler.onBassNote(noteType)
  }

  /**
   * Handle individual keys note events
   */
  public onKeysNote(noteType: InstrumentNoteType): void {
    this.eventHandler.onKeysNote(noteType)
  }

  /**
   * Handle a vocal note edge (true = note-on, false = note-off).
   */
  public onVocalNote(active: boolean): void {
    this.eventHandler.onVocalNote(active)
  }

  /**
   * Advance action-timing waits gated on a raw song-event condition (e.g. an RB3 `led-3` / `fog-on`
   * edge). Forwards straight to the event handler; the RB3 processor is the semantic translator here,
   * the way onDrumNote/onVocalNote are for their events.
   */
  public handleSongEvent(condition: SongEventCondition): void {
    this.eventHandler.handleEvent(condition)
  }

  /**
   * Initiates a blackout effect that fades out all lights.
   *
   * @param duration The duration of the blackout fade in milliseconds.
   * @returns A promise that resolves when the blackout is complete.
   */
  public async blackout(duration: number): Promise<void> {
    await this.systemEffectsController.blackout(duration)
  }

  /**
   * Cancels a blackout mid-fade.
   */
  public cancelBlackout(): void {
    this.systemEffectsController.cancelBlackout()
  }

  /** Whether a timed blackout is still fading. */
  public isBlackoutActive(): boolean {
    return this.systemEffectsController.isBlackoutActive()
  }

  /**
   * Holds or releases an opaque overlay above every cue layer, occluding the rig without stopping
   * it. See {@link SystemEffectsController.holdOcclusion}.
   */
  public holdOcclusion(on: boolean): void {
    this.systemEffectsController.holdOcclusion(on)
  }

  /**
   * Tears down this sequencer's own resources: its tick callback on the shared `Clock` and
   * every currently-active effect. The `Clock` itself is **not** stopped
   * — it's owned externally (so it can be shared across multiple sequencers running in
   * parallel) and its lifecycle is the owner's responsibility.
   */
  public shutdown(): void {
    log.info('PhotonicsSequencer shutdown: starting')

    try {
      // Unregister from the shared clock without stopping it; other sequencers may still be
      // ticking against the same Clock.
      this.clock.offTick(this.handleClockTick)

      this.systemEffectsController.dispose()
      this.removeAllEffects()

      log.info('PhotonicsSequencer shutdown: completed')
    } catch (error) {
      log.error('Error during PhotonicsSequencer shutdown:', error)
    }
  }
}
