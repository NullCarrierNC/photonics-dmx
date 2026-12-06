import { applyWaitUntil, holdNeedsNoEvent, waitForDelayMs, waitsBeforeStart } from './waitUntil'
import { monotonicNowMs } from '../../../shared/time'
import { EffectTransition, RGBIO } from '../../types'
import { LightTransitionController } from './LightTransitionController'
import { isPositionOnly } from './lightBlending'
import { withCurrentAim } from './positionLayers'
import { FrameContext, LightEffectState, ILayerManager, ITransitionEngine } from './interfaces'
import { IEffectManager } from './interfaces'
import { createLogger } from '../../../shared/logger'
const log = createLogger('TransitionEngine')

/**
 * @class TransitionEngine
 * @description Handles moving effect transitions through their states.
 *
 */
export class TransitionEngine implements ITransitionEngine {
  private lightTransitionController: LightTransitionController
  private layerManager: ILayerManager
  private effectManager!: IEffectManager

  /**
   * When an effect on layer > 0 finishes with no successor, removal of its LTC layer
   * state is deferred to the next frame so a cue-called / beat that runs later in the
   * same tick can start a new effect without a one-frame black gap.
   */
  private _pendingLayerRemovals: Array<{
    layer: number
    lightId: string
    /** When true, wait one updateTransitions pass so LTC can composite a terminal snap. */
    deferOneFrame?: boolean
  }> = []

  /**
   * When true, next updateTransitions clears pan/tilt from layer state so fixtures return to
   * configured home via DmxPublisher. Deferred one frame like _pendingLayerRemovals.
   */
  private _pendingPanTiltClear = false

  /**
   * When the last pass ran. A step that follows one ending between frames starts from that step's
   * scheduled end, but never before this, so a step shorter than a frame or a stall carries at most
   * a frame of lateness into the steps after it.
   */
  private _lastPassTime: number | undefined

  /**
   * @constructor
   * @param lightTransitionController The underlying transition controller
   * @param layerManager The layer manager instance
   */
  constructor(lightTransitionController: LightTransitionController, layerManager: ILayerManager) {
    this.lightTransitionController = lightTransitionController
    this.layerManager = layerManager
  }

  /**
   * Gets the current time from monotonicNowMs() for absolute time
   * @returns The current time in milliseconds
   */
  private getCurrentTime(): number {
    return monotonicNowMs()
  }

  public advanceFrame(frame: FrameContext): void {
    this.updateTransitions(frame)
  }

  /**
   * Set the effect manager reference
   * This needs to be set after construction to avoid circular dependencies
   * @param effectManager The effect manager instance
   */
  public setEffectManager(effectManager: IEffectManager): void {
    this.effectManager = effectManager
  }

  /** Applies a transition's `waitUntil` clause, preparing the next transition if it advances. */
  private holdUntil(
    activeEffect: LightEffectState,
    transition: EffectTransition,
    currentTime: number,
  ): void {
    applyWaitUntil(
      activeEffect,
      transition,
      currentTime,
      this.lightTransitionController.getPublishedFrameCount(),
      (effect, next, time) => this.prepareTransition(effect, next, time),
    )
  }

  /**
   * Gives an effect with no lastEndState the one its layer shows now, and returns it. That is a
   * first step that waited, which starts once the held look has gone dark, so it reads the layer
   * without the held look.
   * @param effect The effect to ensure has lastEndState
   */
  private ensureLastEndState(effect: LightEffectState): RGBIO {
    if (!effect.lastEndState) {
      const currentState = this.lightTransitionController.getLightState(
        effect.lightId,
        effect.layer,
        false,
      )
      effect.lastEndState = { ...currentState }
    }
    return effect.lastEndState
  }

  /**
   * Gets the underlying light transition controller
   * @returns The light transition controller
   */
  public getLightTransitionController(): LightTransitionController {
    return this.lightTransitionController
  }

  public schedulePanTiltClear(): void {
    this._pendingPanTiltClear = true
  }

  public cancelPanTiltClear(): void {
    this._pendingPanTiltClear = false
  }

  /**
   * Updates all active transitions using a single timestamp for atomic calculations.
   * This method is called by the Clock system to advance transitions incrementally.
   *
   * @param deltaTime The time elapsed since last update in milliseconds (unused)
   */
  public updateTransitions(frame?: FrameContext): void {
    const currentTime = frame?.frameStartTime ?? this.getCurrentTime()

    const stillDeferred: typeof this._pendingLayerRemovals = []
    for (const { layer, lightId, deferOneFrame } of this._pendingLayerRemovals) {
      if (deferOneFrame) {
        stillDeferred.push({ layer, lightId, deferOneFrame: false })
        continue
      }
      const hasNewEffect = this.layerManager.getActiveEffect(layer, lightId) !== undefined
      const hasQueuedEffect = this.layerManager.getQueuedEffect(layer, lightId) !== undefined
      // A finished move leaves its aim on the layer, so the head holds it and the next move eases
      // from it. Stopping motion clears the aim through the pan/tilt clear.
      const holdsAim = isPositionOnly(this.lightTransitionController.getLightState(lightId, layer))
      if (!hasNewEffect && !hasQueuedEffect && !holdsAim) {
        this.lightTransitionController.removeLightLayer(lightId, layer)
      }
    }
    this._pendingLayerRemovals = stillDeferred

    if (this._pendingPanTiltClear) {
      this.lightTransitionController.clearPanTilt()
      this._pendingPanTiltClear = false
    }

    const effectsToRemove: Array<{ layer: number; lightId: string }> = []

    // Process ALL light effects using the SAME currentTime
    this.layerManager.getActiveEffects().forEach((layerMap, layer) => {
      this.layerManager.setLayerLastUsed(layer, currentTime)

      layerMap.forEach((lightEffect, lightId) => {
        if (lightEffect.currentTransitionIndex >= lightEffect.transitions.length) {
          effectsToRemove.push({ layer, lightId })
          return
        }

        const currentTransition = lightEffect.transitions[lightEffect.currentTransitionIndex]

        // Process state machine - all use the same currentTime
        switch (lightEffect.state) {
          case 'idle':
            this.prepareTransition(
              lightEffect,
              currentTransition,
              Math.min(currentTime, lightEffect.waitEndTime),
            )
            break
          case 'waitingFor':
            this.handleWaitingFor(lightEffect, currentTransition, currentTime)
            break
          case 'transitioning':
            this.handleTransitioning(lightEffect, currentTransition, currentTime)
            break
          case 'waitingUntil':
            this.handleWaitingUntil(lightEffect, currentTransition, currentTime)
            break
          default:
            log.warn(`Unknown state "${lightEffect.state}" for effect "${lightEffect.effect.id}".`)
        }
      })
    })

    this.finalizeCompletedEffects(effectsToRemove)

    // Clean up unused layers
    this.layerManager.cleanupUnusedLayers(currentTime)

    this._lastPassTime = currentTime
  }

  /**
   * When the step after one that ended at `end` starts. Frames notice a step's end late, so the
   * next step starts from the scheduled end, which keeps a chase at its authored speed.
   */
  private nextStepStart(end: number, currentTime: number): number {
    return Math.min(currentTime, Math.max(end, this._lastPassTime ?? end))
  }

  /**
   * Moves an effect on to its next step, which starts at `start`. A step no frame has shown yet,
   * such as one submitted between frames that ends before the next, shows for this frame and its
   * successor starts in the next pass. Past the last step, `start` is when the effect ended.
   */
  private finishStep(effect: LightEffectState, start: number): void {
    effect.currentTransitionIndex += 1
    effect.state = 'idle'
    effect.waitEndTime = start
    if (effect.currentTransitionIndex >= effect.transitions.length) {
      effect.endedAt = start
    }
    const shown =
      effect.startFrame === undefined ||
      this.lightTransitionController.getPublishedFrameCount() > effect.startFrame
    if (shown && effect.currentTransitionIndex < effect.transitions.length) {
      this.prepareTransition(effect, effect.transitions[effect.currentTransitionIndex], start)
    }
  }

  /**
   * Removes each given effect from the active map, fires its completion callback, and starts
   * any queued successor. A slot left empty on a layer above 0 defers its layer state removal
   * through {@link _pendingLayerRemovals}.
   *
   * Removal runs as its own pass over the whole batch before any callback fires. A completion
   * callback can re-enter the graph and submit again, and every name in the batch is free by
   * then, so a submission naming a sibling of the effect that triggered it is accepted.
   *
   * @param effectsToRemove The (layer, light) pairs whose effect has finished
   */
  private finalizeCompletedEffects(
    effectsToRemove: Array<{ layer: number; lightId: string }>,
    options?: { deferLayerRemovalOneFrame?: boolean },
  ): void {
    const finished: Array<{ layer: number; lightId: string; effect: LightEffectState }> = []
    for (const { layer, lightId } of effectsToRemove) {
      const justFinishedEffect = this.layerManager.getActiveEffect(layer, lightId)
      if (!justFinishedEffect) continue
      this.layerManager.removeActiveEffect(layer, lightId)
      finished.push({ layer, lightId, effect: justFinishedEffect })
    }

    for (const { layer, lightId, effect: justFinishedEffect } of finished) {
      if (this.effectManager && typeof this.effectManager.onLightEffectComplete === 'function') {
        this.effectManager.onLightEffectComplete(justFinishedEffect)
      }

      // After callback, check if a new effect was started for this light
      // (callbacks can synchronously add new effects via addEffect)
      const newEffectStarted = this.layerManager.getActiveEffect(layer, lightId) !== undefined

      let startedQueuedEffect = false
      if (!newEffectStarted && this.effectManager) {
        startedQueuedEffect = this.effectManager.startNextEffectInQueue(
          layer,
          lightId,
          justFinishedEffect,
        )
      } else if (!newEffectStarted) {
        const nextQueuedEffect = this.layerManager.getQueuedEffect(layer, lightId)
        if (nextQueuedEffect) {
          log.warn(
            `Cannot start next queued effect for layer ${layer}, light ${lightId} - no effect manager set`,
          )
          this.layerManager.removeQueuedEffect(layer, lightId)
          startedQueuedEffect = true
        }
      }

      if (!startedQueuedEffect && !newEffectStarted) {
        if (layer > 0) {
          this.queuePendingLayerRemoval(layer, lightId, options?.deferLayerRemovalOneFrame === true)
        }
      }
    }
  }

  /**
   * Queues a layer's state for removal next pass, merging with any pending entry for the same
   * (layer, lightId) slot rather than adding a second one. A deferred entry wins the merge, so a
   * slot already waiting one frame for a blend is never removed early by a plain entry landing
   * afterward.
   */
  private queuePendingLayerRemoval(layer: number, lightId: string, deferOneFrame: boolean): void {
    const existing = this._pendingLayerRemovals.find(
      (entry) => entry.layer === layer && entry.lightId === lightId,
    )
    if (existing) {
      existing.deferOneFrame = existing.deferOneFrame || deferOneFrame
      return
    }
    this._pendingLayerRemovals.push({ layer, lightId, deferOneFrame })
  }

  /**
   * Removes and completes every active effect that has advanced past its last transition,
   * including one whose terminal colour already blended in an earlier frame's pass and is only
   * being reaped now. Either way, a layer left empty on a non-base layer waits one more
   * updateTransitions pass before its state is cleared, so the terminal colour still composites
   * for one frame the way an effect finishing inside `updateTransitions` itself would.
   *
   * A song event releases an effect parked on `waitUntilCondition` by advancing it past its
   * last transition, and a cue reacting to that same event raises the effect again in the
   * same synchronous pass. Running on release keeps the name free for that submission.
   */
  public reapCompletedEffects(): void {
    const effectsToRemove: Array<{ layer: number; lightId: string }> = []

    // Collect before mutating: completion callbacks can synchronously add new effects.
    this.layerManager.getActiveEffects().forEach((layerMap, layer) => {
      layerMap.forEach((lightEffect, lightId) => {
        if (lightEffect.currentTransitionIndex >= lightEffect.transitions.length) {
          effectsToRemove.push({ layer, lightId })
        }
      })
    })

    if (effectsToRemove.length === 0) return

    this.finalizeCompletedEffects(effectsToRemove, { deferLayerRemovalOneFrame: true })
  }

  /**
   * Prepares the transition by setting it to the 'waitingFor' state.
   * If no wait is needed, the transition starts immediately.
   *
   * @param activeEffect The active effect record
   * @param transition The current transition to prepare
   * @param currentTime The current timestamp (shared across all calculations)
   */
  public prepareTransition(
    activeEffect: LightEffectState,
    transition: EffectTransition,
    currentTime: number,
  ): void {
    activeEffect.state = 'waitingFor'
    activeEffect.eventsLeft = undefined
    if (!waitsBeforeStart(transition)) {
      this.startTransition(activeEffect, transition, currentTime)
    } else {
      activeEffect.transitionStartTime = currentTime
      if (transition.waitForCondition === 'delay') {
        activeEffect.waitEndTime = currentTime + waitForDelayMs(transition)
      } else {
        activeEffect.waitEndTime = currentTime
      }
    }
  }

  /**
   * Checks if the transition can start now if we're waiting on a delay or immediate start.
   *
   * @param activeEffect The active effect record
   * @param transition The current transition being waited on
   * @param currentTime The current timestamp (shared across all calculations)
   */
  public handleWaitingFor(
    activeEffect: LightEffectState,
    transition: EffectTransition,
    currentTime: number,
  ): void {
    if (transition.waitForCondition === 'delay') {
      if (currentTime >= activeEffect.waitEndTime) {
        const start = this.nextStepStart(activeEffect.waitEndTime, currentTime)
        this.startTransition(activeEffect, transition, start)
      }
    } else if (!waitsBeforeStart(transition)) {
      this.startTransition(activeEffect, transition, currentTime)
    }
  }

  /**
   * Starts a transition and configures the LightTransitionController
   *
   * @param activeEffect The active effect record
   * @param transition The current transition to execute
   * @param currentTime The current timestamp (shared across all calculations)
   */
  public startTransition(
    activeEffect: LightEffectState,
    transition: EffectTransition,
    currentTime: number,
  ): void {
    // The effect's stored state, so each step fades on from where the one before it ended.
    const startState = this.ensureLastEndState(activeEffect)

    // Since this is a per-light effect, we work with the single light in the transition
    const light = transition.lights[0]

    // A colour with no pan/tilt of its own is left as-is: the publisher already parks any undriven
    // axis at the fixture's configured home, so a colour-only transition on a layer above a
    // position or motion layer does not need to (and must not) carry a pan/tilt value that would
    // win the blend and drag the head to home for the transition's duration.
    const color = transition.transform.color

    this.lightTransitionController.setTransition(
      light.id,
      transition.layer,
      withCurrentAim(startState, color, light, this.lightTransitionController),
      color,
      transition.transform.duration,
      transition.transform.easing,
      undefined,
      currentTime,
    )
    activeEffect.startFrame = this.lightTransitionController.getPublishedFrameCount()
    activeEffect.transitionStartTime = currentTime

    if (transition.transform.duration > 0) {
      activeEffect.state = 'transitioning'
      activeEffect.waitEndTime = currentTime + transition.transform.duration
    } else {
      // Duration is 0 — snap to end colour immediately but defer completion to the next
      // frame so the LTC has a chance to blend this layer before it is torn down.
      activeEffect.lastEndState = color
      activeEffect.state = 'waitingUntil'
      activeEffect.waitEndTime = currentTime
      if (transition.waitUntilCondition === 'none') {
        // Intentionally left as 'waitingUntil' — handleWaitingUntil will advance on the
        // next updateTransitions call, after the current frame's blend pass has run.
      } else {
        this.holdUntil(activeEffect, transition, currentTime)
      }
    }
  }

  /**
   * Handles the transitioning state and wait conditions. Checks if the transition is done.
   *
   * @param activeEffect The active effect record
   * @param transition The current transition being processed
   * @param currentTime The current timestamp (shared across all calculations)
   */
  public handleTransitioning(
    activeEffect: LightEffectState,
    transition: EffectTransition,
    currentTime: number,
  ): void {
    this.ensureLastEndState(activeEffect)

    if (currentTime >= activeEffect.waitEndTime) {
      // Since this is a per-light effect, we just update the lastEndState directly
      activeEffect.lastEndState = transition.transform.color
      activeEffect.state = 'waitingUntil'
      const end = activeEffect.waitEndTime
      if (transition.waitUntilCondition === 'none') {
        this.finishStep(activeEffect, this.nextStepStart(end, currentTime))
      } else {
        this.holdUntil(activeEffect, transition, this.nextStepStart(end, currentTime))
      }
    }
  }

  /**
   * Handles the 'waitingUntil' state, checking if we can move to next transition.
   *
   * @param activeEffect The active effect record
   * @param transition The current transition being processed
   * @param currentTime The current timestamp (shared across all calculations)
   */
  public handleWaitingUntil(
    activeEffect: LightEffectState,
    transition: EffectTransition,
    currentTime: number,
  ): void {
    if (transition.waitUntilCondition === 'delay') {
      if (currentTime >= activeEffect.waitEndTime) {
        this.finishStep(activeEffect, this.nextStepStart(activeEffect.waitEndTime, currentTime))
      }
    } else if (transition.waitUntilCondition === 'none' || holdNeedsNoEvent(transition)) {
      // A step of no duration takes no time, and shows for one frame.
      this.finishStep(activeEffect, Math.min(currentTime, activeEffect.waitEndTime))
    }
  }
}
