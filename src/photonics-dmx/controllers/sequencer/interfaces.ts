import type { ResolvedMotionPatternSetting } from '../../cues/node/compiler/ActionEffectFactory'
import { Effect, EffectTransition, RGBIO, TrackedLight } from '../../types'
import { InstrumentNoteType, DrumNoteType } from '../../cues/types/cueTypes'
import { LightTransitionController } from './LightTransitionController'

export interface FrameContext {
  frameStartTime: number
  deltaTime: number
  frameIndex: number
}

/** Active parametric motion run for {@link MotionPatternEngine}. */
export interface ActiveMotionPattern {
  name: string
  config: ResolvedMotionPatternSetting
  lights: TrackedLight[]
  layer: number
  startTime: number
  /** Amplitude scales from 0 to full over this duration (ms). */
  rampUpDurationMs: number
}

/**
 * @interface LightEffectState
 * @description Holds the state for a single light's effect on a specific layer
 */
export interface LightEffectState {
  name: string
  effect: Effect
  transitions: EffectTransition[]
  lightId: string
  layer: number
  currentTransitionIndex: number
  state: 'idle' | 'waitingFor' | 'transitioning' | 'waitingUntil'
  transitionStartTime: number
  waitEndTime: number
  /**
   * The light transition controller's published frame count when the current transition began
   * holding until a beat or measure. Unset for any other hold.
   */
  holdSinceFrame?: number
  /**
   * The light transition controller's published frame count when the current transition started.
   * Once a frame has published since, the transition's colour has been shown.
   */
  startFrame?: number
  /**
   * How many more events the current wait needs, once it has counted one. Unset before that, when
   * the transition's own count applies.
   */
  eventsLeft?: number
  /**
   * The colour the effect's next step fades on from. Unset while a first step waits to start, as
   * that step reads its layer when it starts.
   */
  lastEndState?: RGBIO
  /**
   * The effect this one evicted while its first step waits, whose last colour the layer holds
   * until that step starts. Removing that effect by name takes the colour off.
   */
  heldFrom?: string
  /**
   * When the effect's last step ended, as scheduled, once a timed step has finished it. What runs
   * next on its completion starts from here.
   */
  endedAt?: number
  isPersistent?: boolean
  /**
   * Identifier for grouping lights that belong to the same effect-level
   * persistent run so they can restart in sync once all complete.
   */
  effectRunId?: string
}

/**
 * @interface QueuedEffect
 * @description Represents an effect waiting to be activated for a specific light
 */
export interface QueuedEffect {
  name: string
  effect: Effect
  lightId: string
  isPersistent: boolean
  /**
   * Run this entry belongs to, carried so a light that starts from the queue still counts towards
   * its run. The run's light total is fixed when the run is registered and includes queued lights,
   * so an entry that starts without its id leaves the run one completion short forever.
   */
  effectRunId?: string
}

/**
 * @interface ILayerManager
 * @description Manages the layer hierarchy and state
 */
export interface ILayerManager {
  setLayerLastUsed(layer: number, time: number): void
  getActiveEffects(): Map<number, Map<string, LightEffectState>>
  getEffectQueue(): Map<number, Map<string, QueuedEffect>>

  /**
   * Adds an active effect for a specific light on a layer
   *
   * @param layer The layer number
   * @param lightId The light ID
   * @param effect The light effect state to add
   */
  addActiveEffect(layer: number, lightId: string, effect: LightEffectState): void

  removeActiveEffect(layer: number, lightId: string): void
  getActiveEffect(layer: number, lightId: string): LightEffectState | undefined
  addQueuedEffect(layer: number, lightId: string, effect: QueuedEffect): void
  removeQueuedEffect(layer: number, lightId: string): void
  getQueuedEffect(layer: number, lightId: string): QueuedEffect | undefined
  cleanupUnusedLayers(now: number): void
  getAllLayers(): number[]

  /**
   * Removes the layer from tracking when a layer is explicitly cleared.
   *
   * @param layer The layer to reset tracking for
   */
  resetLayerTracking(layer: number): void

  // State management methods
  getLightTransitionController(): LightTransitionController

  // Per-light effect management
  getActiveEffectsForLight(lightId: string): Map<number, LightEffectState>
  isLayerFreeForLight(layer: number, lightId: string): boolean
  isLayerFree(layer: number): boolean

  // Clear methods for immediate state reset
  clearAllActiveEffects(): void
  clearAllQueuedEffects(): void
  clearAllLayerTracking(): void
}

/**
 * @interface ITransitionEngine
 * @description Handles moving effect transitions through their states
 */
export interface ITransitionEngine {
  setEffectManager(effectManager: IEffectManager): void
  advanceFrame(frame: FrameContext): void
  updateTransitions(frame?: FrameContext): void
  /**
   * Removes and completes every active effect that has advanced past its last transition, so
   * a song event that releases an effect and prompts its re-raise leaves the name free for
   * the new submission.
   */
  reapCompletedEffects(): void
  prepareTransition(
    activeEffect: LightEffectState,
    transition: EffectTransition,
    currentTime: number,
  ): void
  handleWaitingFor(
    activeEffect: LightEffectState,
    transition: EffectTransition,
    currentTime: number,
  ): void
  startTransition(
    activeEffect: LightEffectState,
    transition: EffectTransition,
    currentTime: number,
  ): void
  handleTransitioning(
    activeEffect: LightEffectState,
    transition: EffectTransition,
    currentTime: number,
  ): void
  handleWaitingUntil(
    activeEffect: LightEffectState,
    transition: EffectTransition,
    currentTime: number,
  ): void
  getLightTransitionController(): LightTransitionController
}

/**
 * @interface IEffectManager
 * @description Coordinates the addition, removal, and updating of effects
 */
export interface IEffectManager {
  addEffect(name: string, effect: Effect, isPersistent?: boolean): void
  setEffect(name: string, effect: Effect, isPersistent?: boolean): void
  /**
   * Cancels any active or queued effect on each (layer, light) targeted by the new
   * effect and starts the new transitions immediately. Unlike `addEffect`, a
   * same-name in-flight transition is replaced rather than queued. Mid-transition
   * takeover eases from each light's current state to the new target.
   *
   * Used for state-target effects (e.g. non-blocking `set-position`) where the
   * latest submission must take effect now and an in-flight stale transition
   * would otherwise produce desynchronised motion.
   *
   * @returns True when the effect was applied, false when a gate refused it.
   */
  replaceEffect(name: string, effect: Effect, isPersistent?: boolean): boolean
  /**
   * `replaceEffect` for a caller that parks on a completion callback. The callback held for the
   * displaced run is fired with `cancelled = true`, so a blocking node waiting on it is released.
   *
   * @returns True when the effect was applied, false when a gate refused it.
   */
  replaceEffectWithCallback(
    name: string,
    effect: Effect,
    onComplete: (cancelled: boolean) => void,
    isPersistent?: boolean,
  ): boolean
  /**
   * Resubmits an effect that may still be running. A light running this name carries on where it
   * can: with unchanged steps it runs on as it is, and partway through a first fade of the same
   * length and easing it heads for the new colour from the colour it shows, landing on its own
   * clock. Every other light is replaced as `replaceEffect` does, easing from its current state.
   */
  updateEffect(name: string, effect: Effect): void
  /**
   * `updateEffect` for a caller that parks on completion. The waiter held for `name` hears
   * `cancelled = true` before `onComplete` takes its place.
   *
   * @returns True when the effect was applied, false when a gate refused it.
   */
  updateEffectWithCallback(
    name: string,
    effect: Effect,
    onComplete: (cancelled: boolean) => void,
  ): boolean
  addEffectUnblockedName(name: string, effect: Effect, isPersistent?: boolean): boolean
  setEffectUnblockedName(name: string, effect: Effect, isPersistent?: boolean): boolean
  addEffectUnblockedNameWithCallback(
    name: string,
    effect: Effect,
    onComplete: (cancelled: boolean) => void,
    isPersistent?: boolean,
  ): boolean
  setEffectUnblockedNameWithCallback(
    name: string,
    effect: Effect,
    onComplete: (cancelled: boolean) => void,
    isPersistent?: boolean,
  ): boolean
  removeEffectByLayer(layer: number, shouldRemoveTransitions?: boolean): void
  /** Starts the slot's queued effect. A queued run of the name `after` ran starts as it ended. */
  startNextEffectInQueue(layer: number, lightId: string, after?: LightEffectState): boolean
  /**
   * Notifies the manager that a light finished its effect so that effect-level
   * persistence can determine whether to restart the effect.
   */
  onLightEffectComplete(effect: LightEffectState): void
  getActiveEffectsForLight(lightId: string): Map<number, LightEffectState>
  isLayerFreeForLight(layer: number, lightId: string): boolean
  setState(lights: TrackedLight[], color: RGBIO, time: number): void
}

/**
 * @interface IEffectTransformer
 * @description Transforms effects into transitions grouped by layer and light
 */
export interface IEffectTransformer {
  groupTransitionsByLayerAndLight(
    transitions: EffectTransition[],
  ): Map<number, Map<string, EffectTransition[]>>
  expandTransitionsByLight(transitions: EffectTransition[]): EffectTransition[]
}

/**
 * @interface ISongEventHandler
 * @description Processes beat/measure/keyframe events
 */
export interface ISongEventHandler {
  onBeat(): void
  onMeasure(): void
  onKeyframe(): void
  onKeyframeFirst(): void
  onKeyframeNext(): void
  onKeyframePrevious(): void
  onDrumNote(noteType: DrumNoteType): void
  onGuitarNote(noteType: InstrumentNoteType): void
  onBassNote(noteType: InstrumentNoteType): void
  onKeysNote(noteType: InstrumentNoteType): void
  /** Vocal note edge: true = note-on (singing started), false = note-off (singing stopped). */
  onVocalNote(active: boolean): void
  handleEvent(eventType: SongEventCondition): void
}

/**
 * The song events {@link ISongEventHandler.handleEvent} takes, shared by every layer that forwards
 * one (sequencer, ChainFanout, CueRuntime).
 */
export type SongEventCondition =
  | 'beat'
  | 'measure'
  | 'keyframe'
  | 'keyframe-first'
  | 'keyframe-next'
  | 'keyframe-previous'
  | 'drum-kick'
  | 'drum-red'
  | 'drum-yellow'
  | 'drum-blue'
  | 'drum-green'
  | 'drum-yellow-cymbal'
  | 'drum-blue-cymbal'
  | 'drum-green-cymbal'
  | 'guitar-open'
  | 'guitar-green'
  | 'guitar-red'
  | 'guitar-yellow'
  | 'guitar-blue'
  | 'guitar-orange'
  | 'bass-open'
  | 'bass-green'
  | 'bass-red'
  | 'bass-yellow'
  | 'bass-blue'
  | 'bass-orange'
  | 'keys-open'
  | 'keys-green'
  | 'keys-red'
  | 'keys-yellow'
  | 'keys-blue'
  | 'keys-orange'
  | 'vocal-note'
  | 'vocal-note-off'
  | 'star-power-1-on'
  | 'star-power-2-on'
  | 'star-power-3-on'
  | 'star-power-4-on'
  | 'star-power-1-off'
  | 'star-power-2-off'
  | 'star-power-3-off'
  | 'star-power-4-off'
  | 'led-1'
  | 'led-2'
  | 'led-3'
  | 'led-4'
  | 'led-5'
  | 'led-6'
  | 'led-7'
  | 'led-8'
  | 'led-1-off'
  | 'led-2-off'
  | 'led-3-off'
  | 'led-4-off'
  | 'led-5-off'
  | 'led-6-off'
  | 'led-7-off'
  | 'led-8-off'
  | 'fog-on'
  | 'fog-off'

/**
 * @interface ISystemEffectsController
 * @description Controls system-wide effects like blackouts
 */
export interface ISystemEffectsController {
  isBlackoutActive(): boolean
  cancelBlackout(): void
  holdOcclusion(on: boolean): void
  isOcclusionHeld(): boolean
  setOnBlackoutCompleteCallback(callback: () => void): void
}

/**
 * @interface ILightingController
 * @description Main interface for the lighting system
 */
export interface ILightingController {
  addEffect(name: string, effect: Effect, isPersistent?: boolean): void
  setEffect(name: string, effect: Effect, isPersistent?: boolean): void
  /**
   * Cancels any active or queued effect on each (layer, light) targeted by the new
   * effect and starts the new transitions immediately. See {@link IEffectManager.replaceEffect}.
   */
  replaceEffect(name: string, effect: Effect, isPersistent?: boolean): boolean
  /**
   * `replaceEffect` for a caller that parks on a completion callback.
   * See {@link IEffectManager.replaceEffectWithCallback}.
   */
  replaceEffectWithCallback(
    name: string,
    effect: Effect,
    onComplete: (cancelled: boolean) => void,
    isPersistent?: boolean,
  ): boolean
  /** Resubmits an effect that may still be running. See {@link IEffectManager.updateEffect}. */
  updateEffect(name: string, effect: Effect): void
  /**
   * `updateEffect` for a caller that parks on completion.
   * See {@link IEffectManager.updateEffectWithCallback}.
   */
  updateEffectWithCallback(
    name: string,
    effect: Effect,
    onComplete: (cancelled: boolean) => void,
  ): boolean
  addEffectUnblockedName(name: string, effect: Effect, isPersistent?: boolean): boolean
  setEffectUnblockedName(name: string, effect: Effect, isPersistent?: boolean): boolean
  /**
   * Submits unless the name is already running. Returns true when `onComplete` will be called
   * later, on this effect or, for a name already running, when that run ends. Returns false when
   * the submission was refused, and then `onComplete` is never called. It is never called during
   * the submission itself.
   */
  addEffectUnblockedNameWithCallback(
    name: string,
    effect: Effect,
    onComplete: (cancelled: boolean) => void,
    isPersistent?: boolean,
  ): boolean
  setEffectUnblockedNameWithCallback(
    name: string,
    effect: Effect,
    onComplete: (cancelled: boolean) => void,
    isPersistent?: boolean,
  ): boolean
  removeEffectByLayer(layer: number, shouldRemoveTransitions?: boolean): void
  removeEffect(name: string, layer: number): void
  removeAllEffects(): void
  /**
   * Hold or release an opaque overlay above every cue layer. Occludes the rig without stopping it:
   * the running cue keeps advancing and reappears at its natural state when the overlay is released.
   */
  holdOcclusion(on: boolean): void
  getActiveEffectsForLight(lightId: string): Map<number, LightEffectState>
  isLayerFreeForLight(layer: number, lightId: string): boolean
  setState(lights: TrackedLight[], color: RGBIO, time: number): void
  /**
   * Take each light's look now. The call returned holds it over the cue layers and fades it out
   * over `fadeMs`, so a cue started in between fades in under the look it replaces.
   */
  captureLook(lights: TrackedLight[]): (fadeMs: number) => void

  /**
   * Milliseconds between frames. A caller that changes state on its own timer reads this to stay
   * inside what a frame can show: two changes between frames are sampled once, so the same one
   * wins every time and the light holds it.
   */
  getFrameIntervalMs(): number

  /** The slowest rate a frame reaches the wire at, 0 when every frame is sent. */
  getOutputRateHz(): number

  /**
   * Next frame: clear pan/tilt from layer state so fixtures use home in DmxPublisher.
   * Used when motion cues stop without a replacement.
   */
  schedulePanTiltClear(): void

  /**
   * Cancel a pending deferred pan/tilt clear (e.g. a new motion cue starts same tick).
   */
  cancelPanTiltClear(): void

  /**
   * Start continuous parametric motion (pan/tilt waveforms) on the given layer.
   */
  addMotionPattern(
    name: string,
    config: ResolvedMotionPatternSetting,
    lights: TrackedLight[],
    layer: number,
    rampUpDurationMs: number,
  ): void

  /** Stop a parametric motion run and remove its layer state. */
  removeMotionPattern(name: string): void

  /** Active motion-pattern run, if any (for idempotent re-submission). */
  getMotionPattern(name: string): ActiveMotionPattern | undefined

  /**
   * Update resolved motion-pattern fields on an active run without resetting phase (e.g. `bearingDeg` only).
   * No-op if no pattern is registered for `name`.
   */
  updateMotionPatternConfig(name: string, config: ResolvedMotionPatternSetting): void

  /**
   * Called after {@link removeAllEffects} has dropped every motion pattern, so a cue handler that
   * still reports a motion cue learns its pattern is gone. Returns the unsubscribe.
   */
  onMotionPatternsCleared(listener: () => void): () => void

  /**
   * Calls `listener` with each effect a submission puts on the sequencer, when it is accepted.
   * Returns the unsubscribe.
   */
  onEffectApplied(listener: (effect: Effect) => void): () => void

  /**
   * Calls `listener` with each song event the sequencer acts on, once the effects waiting on it
   * have started or moved on. Returns the unsubscribe.
   */
  onSongEvent(listener: (condition: SongEventCondition) => void): () => void

  /**
   * Remove a completion callback for an effect.
   */
  removeEffectCallback(name: string): void

  // Song event handling methods
  onBeat(): void
  onMeasure(): void
  onKeyframe(): void
  onKeyframeFirst(): void
  onKeyframeNext(): void
  onKeyframePrevious(): void
  onDrumNote(noteType: DrumNoteType): void
  onGuitarNote(noteType: InstrumentNoteType): void
  onBassNote(noteType: InstrumentNoteType): void
  onKeysNote(noteType: InstrumentNoteType): void
  /** Vocal note edge: true = note-on (singing started), false = note-off (singing stopped). */
  onVocalNote(active: boolean): void
  /** Advance action-timing waits gated on a raw song-event condition (e.g. an RB3 `led-3` / `fog-on`
   *  edge). The RB3 cue-mode processor produces these; instrument/beat events use the on* methods. */
  handleSongEvent(condition: SongEventCondition): void

  // System effects methods
  blackout(duration: number): Promise<void>
  cancelBlackout(): void
  /** Whether a timed blackout is still fading. */
  isBlackoutActive(): boolean

  // Lifecycle methods
  shutdown(): void
}
