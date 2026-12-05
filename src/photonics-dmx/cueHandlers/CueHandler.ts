import { EventEmitter } from 'events'
import {
  CueData,
  CueType,
  DrumNoteType,
  InstrumentNoteType,
  cueTypeToStrobeSlot,
  isHandlerOwnedCueType,
  isStarPowerCueType,
  isStrobeCueType,
  isVocalActive,
  runsOverLook,
} from '../cues/types/cueTypes'
import type { MotionCueRef } from '../cues/types/cueTypes'
import { ILightingController } from '../controllers/sequencer/interfaces'
import { HAND_OVER_FADE_MS } from '../controllers/sequencer/lookHandOver'
import { DmxLightManager } from '../controllers/DmxLightManager'
import { StrobeStateManager } from '../controllers/StrobeStateManager'
import { firstFlashMs } from '../controllers/outputPacing'
import {
  FirstFlashHold,
  RetiringStrobes,
  StrobeFlashStart,
  StrobeStopHold,
} from '../controllers/strobeStopHold'
import { StrobeRefusal, stopHoldUntil, type StrobeFlash } from '../controllers/strobeStopPolicy'
import { INetCue, CueStyle } from '../cues/interfaces/INetCue'
import { CueRegistry } from '../cues/registries/CueRegistry'
import type { RuntimeBroadcaster } from '../runtime/broadcaster'
import type { MotionCueChangePayload } from '../../shared/ipc/common'
import { createLogger } from '../../shared/logger'
import { monotonicNowMs } from '../../shared/time'
import { MotionSelectionCoordinator, type MotionChangeChannel } from './MotionSelectionCoordinator'
import { StarPowerSlot } from './StarPowerSlot'
import { RigClaimState } from './RigClaimState'
import { LookHold } from './LookHold'
import { runStopStep } from './stopStep'

const log = createLogger('CueHandler')

/**
 * CueHandler runs one net domain's cues against one rig: the YARG network listener and the RB3
 * cue-mode processor each drive their own handler per chain, told apart only by which registry and
 * motion-change channel they are constructed with.
 *
 * Cue selection is delegated to CueRegistry.getCueImplementation(cueType, trackMode), which uses
 * active/enabled groups, consistency tracking, stage-kit preference when applicable,
 * and default-group fallback when no active group implements the cue.
 *
 * Motion cues run in parallel with the lighting cue. Which one runs is decided by the domain's
 * {@link MotionSelectionCoordinator}, shared by every chain's handler so all rigs run the same
 * motion cue and the renderer hears one change per decision. This handler applies the decision to
 * its own sequencer. Simulated cues (trackMode === 'simulated') skip motion selection, and motion
 * simulation IPC drives their motion.
 *
 * Reminder: setEffect clears all running effects, regardless of layer.
 * Layer 0 will maintain its state though.
 * addEffect will not clear other effects unless it's on the same layer.
 */
export type CueHandlerOptions = {
  getMotionCueMinimumHoldMs?: () => number
  /** Probability (0-100) that an automatic motion cue pick will play on a new lighting cue. Defaults to 100 (always). */
  getMotionCueProbabilityPercent?: () => number
  runtimeBroadcaster?: RuntimeBroadcaster
  /** Cue registry to resolve against. Defaults to the process-wide YARG instance; another domain
   *  (RB3 cue mode) passes its own so its selections stay isolated. */
  registry?: CueRegistry
  /** Which motion-cue-change channel to broadcast on. Defaults to YARG; RB3 cue mode passes its own
   *  so its motion selections don't surface as YARG changes. */
  motionChangeChannel?: MotionChangeChannel
  /**
   * The domain's shared motion selection. Handlers on different rig chains pass the same one so
   * every rig runs the motion cue it picks. A handler built without one decides on its own, from
   * the motion options above.
   */
  motionCoordinator?: MotionSelectionCoordinator
  /**
   * The strobe slot the publisher reads, shared by every handler that drives one rig graph. A
   * handler built without one keeps its own.
   */
  strobeState?: StrobeStateManager
  /**
   * Whether the star power overlay shows, shared by every handler that drives one rig graph. A
   * handler built without one keeps its own.
   */
  starPowerShows?: RigClaimState
  /**
   * Whether a chart blackout or the Fallback holds the look, shared by every handler that
   * drives one rig graph. A handler built without one keeps its own.
   */
  lookHeld?: RigClaimState
}

class CueHandler extends EventEmitter {
  private readonly _lightManager: DmxLightManager
  private readonly _sequencer: ILightingController
  private readonly registry: CueRegistry
  private readonly motionCoordinator: MotionSelectionCoordinator
  private readonly strobeState: StrobeStateManager
  private readonly unsubscribeMotionWipe: () => void
  private currentPrimaryCue: INetCue | null = null
  private currentSecondaryCue: INetCue | null = null
  /** The cue type the secondary overlay serves. Unticking it stops the overlay. */
  private currentSecondaryType: CueType | null = null
  /**
   * Set once a secondary runs over the held primary. The secondary can replace the primary's
   * effects on a layer they share, so the chart's return to that primary starts it afresh.
   */
  private primaryDrawnOver = false
  private currentStrobeCue: INetCue | null = null
  private currentStrobeType: CueType | null = null
  /** The star power overlay, in a slot of its own beside the strobe, and its per-frame events. */
  private readonly starPower: StarPowerSlot
  /** When the running strobe cue started. */
  private strobeStartedAt = 0
  /** When the running strobe cue's latest lit flash started. */
  private readonly strobeFlash = new StrobeFlashStart()
  /** Holds a Strobe_Off until the strobe's first flash has been shown. */
  private readonly strobeStopHold = new StrobeStopHold()
  private readonly firstFlashHold = new FirstFlashHold(this.strobeFlash, this.strobeStopHold)
  private readonly retiringStrobes = new RetiringStrobes<INetCue>()
  /** The strobe Strobes Disabled kept off, which a song's end also lets go. */
  private readonly refusal = new StrobeRefusal<CueType>()
  private readonly unsubscribeStrobeGate: () => void
  private readonly unsubscribeEffectApplied: () => void
  private readonly unsubscribeSongEvent: () => void
  /** The motion cue this chain last pointed its sequencer at, or null while its heads are home. */
  private appliedMotionCue: INetCue | null = null
  private cueHistory: CueType[] = []
  private currentCue?: CueType
  private executionCount = 0
  private cueStartTime = 0
  private lastCueChangeTime = 0
  private previousCueData?: Partial<CueData>
  /** Tracks whether any vocal/harmony part was active on the previous frame, for note-on/off edge detection. */
  private wasVocalActive = false
  /**
   * Set while a chart-driven Blackout_Slow holds, so the next resolved non-strobe cue can end the
   * sequencer's fade before it executes: the fade is almost always still running (YARG keeps
   * re-dispatching), and its blackout gate would otherwise refuse that cue's first submission.
   * The fade ends in an instant blackout rather than a cancel, because a cancel uncovers the
   * previous cue's look until the new cue first draws, which can be a beat or a measure away.
   */
  private pendingSlowBlackoutEnd = false
  /** Whether a chart blackout or the Fallback holds this rig's look. */
  private readonly lookHold: LookHold

  public setManualMotionRef(ref: MotionCueRef | null): void {
    this.motionCoordinator.setManualMotionRef(ref)
  }

  public setMotionEnabled(enabled: boolean): void {
    this.motionCoordinator.setMotionEnabled(enabled)
    if (!enabled) {
      this.applyMotionCue(null)
    }
  }

  constructor(
    lightManager: DmxLightManager,
    photonicsSequencer: ILightingController,
    options?: CueHandlerOptions,
  ) {
    super()
    this._lightManager = lightManager
    this._sequencer = photonicsSequencer
    this.registry = options?.registry ?? CueRegistry.getInstance()
    this.strobeState = options?.strobeState ?? new StrobeStateManager()
    this.motionCoordinator =
      options?.motionCoordinator ??
      new MotionSelectionCoordinator({
        registry: this.registry,
        getMotionCueMinimumHoldMs: options?.getMotionCueMinimumHoldMs,
        getMotionCueProbabilityPercent: options?.getMotionCueProbabilityPercent,
        runtimeBroadcaster: options?.runtimeBroadcaster,
        motionChangeChannel: options?.motionChangeChannel,
      })
    this.unsubscribeMotionWipe = this._sequencer.onMotionPatternsCleared(() => {
      this.onMotionPatternsWiped()
    })
    this.unsubscribeStrobeGate = this.strobeState.onOutputDisabled(() => this.refuseRunningStrobe())
    this.unsubscribeEffectApplied = this._sequencer.onEffectApplied((effect, name) => {
      if (this.firstFlashHold.submitting) return
      if (this.currentStrobeCue && effect.source === this.currentStrobeCue.id) {
        this.strobeFlash.submittedWithFade(effect, name)
        this.firstFlashHold.drawn(() => {
          if (this.currentStrobeCue) this.stopStrobeAfterFirstFlash()
        })
      }
    })
    this.unsubscribeSongEvent = this._sequencer.onSongEvent((condition) =>
      this.strobeFlash.event(condition),
    )
    this.lookHold = new LookHold(options?.lookHeld ?? new RigClaimState())
    this.starPower = new StarPowerSlot({
      sequencer: this._sequencer,
      shows: options?.starPowerShows ?? new RigClaimState(),
      lookHeld: () => this.lookHold.held,
      resolve: (frame) => this.resolveCue(CueType.StarPower, frame),
      run: (cue, data) => this.runCue(cue, CueType.StarPower, data),
      stop: (cue) => cue.onStop?.(this._sequencer),
    })
  }

  /** The domain's shared motion selection this handler applies. */
  public getMotionCoordinator(): MotionSelectionCoordinator {
    return this.motionCoordinator
  }

  /** The motion cue this handler's domain is running, as the renderer should show it. */
  public getRunningMotionCue(): MotionCueChangePayload {
    return this.motionCoordinator.getRunningMotionRef()
  }

  /** A new song starts with no chart blackout held, so a strobe that opens it plays. */
  public notifySongStart(): void {
    this.registry.onSongStart()
    this.registry.onMotionSongStart()
    this.lookHold.clear()
  }

  public notifySongEnd(): void {
    this.registry.onSongEnd()
    this.registry.onMotionSongEnd()
    this.lookHold.clear()
    this.refusal.clear()
  }

  public reset(): void {
    this.registry.reset()
    this.resetCueHistory()
  }

  private resetCueHistory(): void {
    this.cueHistory = []
    this.currentCue = undefined
    this.executionCount = 0
    this.cueStartTime = 0
    this.lastCueChangeTime = 0
    this.resetInputEdgeState()
  }

  /** Clears per-frame edge baselines without disturbing primary cue history or registry state. */
  public resetInputEdgeState(): void {
    this.previousCueData = undefined
    this.starPower.clearEvents()
    this.wasVocalActive = false
    this.pendingSlowBlackoutEnd = false
    this.lookHold.clear()
    this.refusal.clear()
  }

  /** Stops this rig's strobe as a Strobe_Off does, leaving per-frame edge baselines alone. */
  public stopActiveStrobe(): void {
    this.strobeStopHold.cancel()
    this.retiringStrobes.endAll((cue) => this.endStrobe(cue))
    this.refusal.clear()
    if (this.currentStrobeCue) {
      this.endStrobe(this.currentStrobeCue)
      this.currentStrobeCue = null
      this.currentStrobeType = null
    }
    this.strobeFlash.resetWithFade(null, 0)
    this.strobeState.setActive(null, 'net', this)
    this.registry.slotStopped('strobe')
  }

  /** Stops the star power overlay, removes what it draws and ends the selection's hold on it. */
  public stopStarPower(): void {
    this.starPower.stop()
    this.registry.slotStopped('star-power')
  }

  /** Stops the strobe as Strobe_Off asks, once the flash it shows has been shown. */
  private stopStrobeAfterFirstFlash(): void {
    if (!this.currentStrobeCue) {
      this.stopActiveStrobe()
      return
    }
    const cue = this.currentStrobeCue
    this.firstFlashHold.hold(
      this.firstFlashMs(),
      () => cue.retire(this._sequencer),
      (name, effect) => this._sequencer.replaceEffect(name, effect),
    )
    this.strobeStopHold.stopAfterFlash(
      () => stopHoldUntil(this.strobeStartedAt, this.shownFlash(), this.firstFlashMs()),
      () => this.strobeFlash.startedAt,
      () => this.stopActiveStrobe(),
    )
  }

  /** Ends a strobe another one replaced once the flash it is showing has been shown. */
  private retireStrobe(cue: INetCue | null): void {
    if (!cue) return
    const flash = this.shownFlash()
    if (flash) cue.retire(this._sequencer)
    this.retiringStrobes.retire(cue, flash, this.firstFlashMs(), (old) => this.endStrobe(old))
  }

  /** Stops a strobe's cue. A stop that throws is logged, so the strobe slot still changes. */
  private endStrobe(cue: INetCue): void {
    this.stopStep('stopping the strobe', () => cue.onStop?.(this._sequencer))
  }

  private firstFlashMs(): number {
    return firstFlashMs(this._sequencer.getFrameIntervalMs(), this._sequencer.getOutputRateHz())
  }

  /** The flash the running strobe shows, or null while it has lit nothing. */
  private shownFlash(): StrobeFlash | null {
    return this.strobeFlash.shown()
  }

  /** Stops the running strobe as a Strobe_Off does, and keeps it off. */
  private refuseRunningStrobe(): void {
    const running = this.currentStrobeType
    if (running === null) return
    this.stopActiveStrobe()
    this.refusal.refuse(running)
  }

  /**
   * Stops the strobe and star power slots and clears per-frame edge baselines at session
   * boundaries.
   */
  public resetSessionState(): void {
    this.stopActiveStrobe()
    this.stopStarPower()
    this.resetInputEdgeState()
  }

  private addHistoryToCueData(cueType: CueType, parameters: CueData): CueData {
    const now = monotonicNowMs()

    // Strobe cues (including Strobe_Off) and star power run in their own slots over the look, so a
    // dispatch of one reports the primary state as it stands.
    if (runsOverLook(cueType)) {
      return {
        ...parameters,
        previousCue:
          this.cueHistory.length > 0 ? this.cueHistory[this.cueHistory.length - 1] : undefined,
        cueHistory: [...this.cueHistory],
        executionCount: this.executionCount,
        cueStartTime: this.cueStartTime,
        timeSinceLastCue: now - this.lastCueChangeTime,
        previousFrame: this.previousCueData,
      }
    }

    if (this.currentCue !== cueType) {
      if (this.currentCue && this.currentCue !== cueType) {
        this.cueHistory.push(this.currentCue)

        if (this.cueHistory.length > 5) {
          this.cueHistory.shift()
        }
      }

      this.currentCue = cueType
      this.executionCount = 1
      this.lastCueChangeTime = now
      this.cueStartTime = now
    } else {
      this.executionCount++
    }

    const historicCueData: CueData = {
      ...parameters,
      previousCue:
        this.cueHistory.length > 0 ? this.cueHistory[this.cueHistory.length - 1] : undefined,
      cueHistory: [...this.cueHistory],
      executionCount: this.executionCount,
      cueStartTime: this.cueStartTime,
      timeSinceLastCue: now - this.lastCueChangeTime,
      previousFrame: this.previousCueData,
    }

    this.previousCueData = {
      vocalNote: parameters.vocalNote,
      harmony0Note: parameters.harmony0Note,
      harmony1Note: parameters.harmony1Note,
      harmony2Note: parameters.harmony2Note,
      beat: parameters.beat,
      keyframe: parameters.keyframe,
      fogState: parameters.fogState,
      ledBanks: parameters.ledBanks,
      guitarNotes: parameters.guitarNotes,
      bassNotes: parameters.bassNotes,
      keysNotes: parameters.keysNotes,
      drumNotes: parameters.drumNotes,
    }

    return historicCueData
  }

  public addCueHandledListener(listener: (data: CueData) => void): void {
    this.on('cueHandled', listener)
  }

  public removeCueHandledListener(listener: (data: CueData) => void): void {
    this.off('cueHandled', listener)
  }

  /**
   * Handle a beat event from YARG
   */
  public handleBeat(): void {
    this._sequencer.onBeat()
  }

  /**
   * Handle a measure event from YARG
   */
  public handleMeasure(): void {
    this._sequencer.onBeat()
    this._sequencer.onMeasure()
  }

  public handleKeyframeFirst(): void {
    this._sequencer.onKeyframeFirst()
  }

  public handleKeyframeNext(): void {
    this._sequencer.onKeyframeNext()
  }

  public handleKeyframePrevious(): void {
    this._sequencer.onKeyframePrevious()
  }

  public handleDrumNote(noteType: DrumNoteType, _data: CueData): void {
    this._sequencer.onDrumNote(noteType)
  }

  public handleGuitarNote(noteType: InstrumentNoteType, _data: CueData): void {
    this._sequencer.onGuitarNote(noteType)
  }

  public handleBassNote(noteType: InstrumentNoteType, _data: CueData): void {
    this._sequencer.onBassNote(noteType)
  }

  public handleKeysNote(noteType: InstrumentNoteType, _data: CueData): void {
    this._sequencer.onKeysNote(noteType)
  }

  /**
   * Detect vocal note-on / note-off edges from the current frame's vocal and harmony
   * values and forward them to the sequencer. "Singing" is any vocal or harmony part
   * above zero; an edge fires only when that aggregate active state changes.
   */
  public handleVocalNote(data: CueData): void {
    const isActive = isVocalActive(data)

    if (isActive !== this.wasVocalActive) {
      this._sequencer.onVocalNote(isActive)
      this.wasVocalActive = isActive
    }
  }

  /**
   * Run one dispatch. `dispatchToken` identifies the dispatch to the motion coordinator. The
   * fan-out passes one object to every chain's handler so they all apply the same motion decision,
   * and a direct caller leaves it out and gets a decision of its own.
   */
  public async handleCue(
    cueType: CueType,
    parameters: CueData,
    dispatchToken: object = {},
  ): Promise<void> {
    const incomingIsStrobe = isStrobeCueType(cueType)
    // Update CueData with history and context information. addHistoryToCueData no-ops the
    // primary-cue accounting for strobe cues so a held strobe does not thrash it.
    const historicCueData = this.addHistoryToCueData(cueType, parameters)

    // Cues the handler acts on itself never reach the registry.
    if (isHandlerOwnedCueType(cueType)) {
      switch (cueType) {
        case CueType.Blackout_Fast:
        case CueType.Blackout_Spotlight:
        case CueType.NoCue:
          this.pendingSlowBlackoutEnd = false
          this.lookHold.chartBlackout()
          this.stopCurrentCue()
          void this._sequencer.blackout(0)
          this.emit('cueHandled', historicCueData)
          return
        case CueType.Blackout_Slow:
          this.pendingSlowBlackoutEnd = true
          this.lookHold.chartBlackout()
          this.stopCurrentCue()
          void this._sequencer.blackout(500)
          this.emit('cueHandled', historicCueData)
          return
        case CueType.Strobe_Off:
          this.stopStrobeAfterFirstFlash()
          this.emit('cueHandled', historicCueData)
          return
        case CueType.Keyframe_First:
        case CueType.Keyframe_Next:
        case CueType.Keyframe_Previous:
          this.handleKeyframe()
          this.emit('cueHandled', historicCueData)
          return
        default: {
          const unhandled: never = cueType
          throw new Error(`Handler-owned cue type '${String(unhandled)}' has no case`)
        }
      }
    }

    if (isStarPowerCueType(cueType)) {
      if (await this.starPower.dispatch(parameters, historicCueData)) {
        this.emit('cueHandled', historicCueData)
      }
      return
    }

    if (
      incomingIsStrobe &&
      (!this.refusal.allows(cueType, this.strobeState.isOutputEnabled()) || this.lookHold.held)
    ) {
      this.emit('cueHandled', historicCueData)
      return
    }
    // A non-strobe cue past this point settles the hold, resolved or not: a blackout's ends, since
    // the chart moved on, and the Fallback's holds while it is the look.
    if (!incomingIsStrobe) this.lookHold.lookPlays(cueType)

    const trackMode = parameters.trackMode || 'tracked'
    const cue = this.resolveCue(cueType, parameters)

    const runs: Promise<void>[] = []
    let handOver: ((fadeMs: number) => void) | null = null
    if (cue) {
      const incomingIsSecondary = cue.style === CueStyle.Secondary
      // End a running fade before this cue executes (see the field comment). Beyond the chart's
      // Blackout_Slow, a new primary cue also ends a fade the previous cue's own blackout action
      // started, which would refuse the new cue's first submission the same way. Strobes run on top
      // of whatever is already showing and must not touch it. A primary a secondary ran over
      // starts afresh, as a new one does.
      const incomingIsNewPrimary =
        !incomingIsStrobe &&
        !incomingIsSecondary &&
        (this.currentPrimaryCue !== cue || this.primaryDrawnOver)
      if (
        (this.pendingSlowBlackoutEnd && !incomingIsStrobe) ||
        (incomingIsNewPrimary && this._sequencer.isBlackoutActive())
      ) {
        this.pendingSlowBlackoutEnd = false
        void this._sequencer.blackout(0)
      }

      if (incomingIsStrobe) {
        // A strobe back on before its stop landed carries on as it was.
        this.strobeStopHold.cancel()
        // Strobes run on top of primary and secondary overlays; track separately so Strobe_Off only clears strobes.
        if (this.currentStrobeCue !== cue) {
          this.retireStrobe(this.currentStrobeCue)
          const resumed = this.retiringStrobes.resume(cue)
          this.strobeStartedAt = monotonicNowMs()
          this.strobeFlash.resumeFrom(resumed)
        }
        this.currentStrobeCue = cue
        this.currentStrobeType = cueType
        this.strobeState.setActive(cueTypeToStrobeSlot(cueType), 'net', this)
      } else if (incomingIsSecondary) {
        // Another library's secondary take on the primary's cue type ends that primary, as a new
        // primary look would.
        const primary = this.currentPrimaryCue
        if (primary?.cueId === cue.cueId) {
          this.stopStep('stopping the primary cue', () => primary.onStop?.(this._sequencer))
          this.currentPrimaryCue = null
        }
        // Non-strobe overlays run concurrently with primary and strobes, but replace the existing secondary overlay.
        if (this.currentSecondaryCue !== cue) {
          this.stopStep('stopping the secondary cue', () => this.stopSecondaryCue())
        }
        this.currentSecondaryCue = cue
        this.currentSecondaryType = cueType
        if (this.currentPrimaryCue) this.primaryDrawnOver = true
      } else {
        // Primary: stop the previous primary when switching to a different cue instance (e.g. a
        // different group), and the held one when a secondary ran over it.
        if (this.currentPrimaryCue && incomingIsNewPrimary) {
          // Another library's take on the same cue type fades in under the look it replaces.
          if (this.currentPrimaryCue !== cue && this.currentPrimaryCue.cueId === cue.cueId) {
            handOver = this._sequencer.captureLook(
              this._lightManager.getLights(['front', 'back'], 'all'),
            )
          }
          const previous = this.currentPrimaryCue
          this.stopStep('stopping the primary cue', () => previous.onStop?.(this._sequencer))
          this.currentPrimaryCue = null
        }
        this.endSecondaryForLook()
        this.currentPrimaryCue = cue
        this.primaryDrawnOver = false
      }

      // A look carries the frame's star power events. A strobe carries none.
      const data = incomingIsStrobe
        ? historicCueData
        : { ...historicCueData, starPowerEvents: this.starPower.lookEvents(parameters) }
      runs.push(this.runCue(cue, cueType, data))
      // Drawn after the cue's first submission, which clears the rig.
      handOver?.(HAND_OVER_FADE_MS)
    } else if (incomingIsStrobe) {
      // A strobe speed with no cue to run leaves the strobe slot empty.
      this.stopActiveStrobe()
    } else if (cueType === this.currentSecondaryType) {
      this.stopStep('stopping the secondary cue', () => this.stopSecondaryCue())
    }
    // The registry logs (and dedups) a missing cue implementation.

    // Strobe cues run in their own slot and must not drive motion selection. The coordinator reads
    // a new cue from the cue type each dispatch carries, so only non-strobe cues reach it.
    if (trackMode !== 'simulated' && !incomingIsStrobe) {
      // The Fallback is a self-contained idle look; never layer an automatic motion cue on top of
      // it. Treat it like motion-disabled so any motion left over from the previous cue is stopped
      // (and the heads homed) and no new pick is made.
      if (!this.motionCoordinator.isMotionEnabled() || cueType === CueType.Fallback) {
        this.motionCoordinator.clear(dispatchToken, cueType)
        this.applyMotionCue(null)
      } else {
        this.motionCoordinator.select(dispatchToken, { cueKey: cueType })
        runs.push(this.runMotionCue(this.motionCoordinator.getCurrent(), historicCueData))
      }
    }

    // The lighting and motion cues both run up to their first await before this yields, so a beat
    // raised once the frame is dispatched reaches whatever either submitted to wait for it.
    await Promise.all(runs)
    this.emit('cueHandled', historicCueData)
  }

  /**
   * The implementation a dispatch runs. A forced group (RB3 game-mode primary rotation, any track
   * mode) wins, then the simulation group, otherwise normal active-group selection. Both forced
   * paths use the deterministic group resolver.
   */
  private resolveCue(cueType: CueType, parameters: CueData): INetCue | null {
    // Use trackMode, defaulting to 'tracked' if not specified
    const trackMode = parameters.trackMode || 'tracked'
    const forcedGroup =
      parameters.preferredCueGroup ??
      (trackMode === 'simulated' ? parameters.simulationCueGroup : undefined)
    const forcedCue = forcedGroup
      ? this.registry.getCueImplementationFromGroup(cueType, forcedGroup, trackMode)
      : null
    // RB3 forces its rotated group on every dispatch, strobes included, but only the Stage Kit
    // group ships strobes. A forced group missing the cueType plays it from the default group,
    // active or not, ahead of any other active group. Normal selection runs only when the default
    // lacks it.
    return forcedCue ?? this.registry.getCueImplementation(cueType, trackMode)
  }

  private async runCue(cue: INetCue, cueType: CueType, data: CueData): Promise<void> {
    try {
      await cue.execute(data, this._sequencer, this._lightManager)
    } catch (error) {
      log.error(`Cue ${cueType} execution failed:`, error)
    }
  }

  /** Point this chain at the coordinator's motion cue and run it against this chain's sequencer. */
  private async runMotionCue(motionCue: INetCue | null, data: CueData): Promise<void> {
    this.applyMotionCue(motionCue)
    if (!motionCue) {
      return
    }
    try {
      await motionCue.execute(data, this._sequencer, this._lightManager)
    } catch (error) {
      log.error('Motion cue execution failed:', error)
      this.motionCoordinator.stopIfCurrent(motionCue)
      this.applyMotionCue(null)
    }
  }

  /**
   * Record which motion cue this chain runs. A change to a cue cancels a pending pan/tilt clear so
   * the new motion is not homed on its first frame. A change to nothing homes this chain's heads.
   */
  private applyMotionCue(motionCue: INetCue | null): void {
    if (motionCue === this.appliedMotionCue) {
      return
    }
    if (motionCue) {
      this._sequencer.cancelPanTiltClear()
    } else {
      this._sequencer.schedulePanTiltClear()
    }
    this.appliedMotionCue = motionCue
  }

  /** This chain's sequencer dropped its motion patterns without a pick asking it to. */
  private onMotionPatternsWiped(): void {
    if (!this.appliedMotionCue) {
      return
    }
    this.appliedMotionCue = null
    this.motionCoordinator.notifyExternalWipe()
  }

  /**
   * External trigger (RB3 switch-timer + Light-1 edge): force a probability-gated motion re-pick.
   * The swapped cue runs on the next frame dispatch (the RB3 keepalive), so this does not execute
   * it. The fan-out passes one `token` to every chain so they share the pick. No-op while motion is
   * disabled.
   */
  public requestMotionRepick(token: object = {}): void {
    if (!this.motionCoordinator.isMotionEnabled()) {
      return
    }
    this.motionCoordinator.select(token, { force: true })
    this.applyMotionCue(this.motionCoordinator.getCurrent())
  }

  /**
   * Stop all tracked cues (primary, secondary, strobe, star power) and call their onStop lifecycle
   * methods. A step that throws is logged and the rest still run.
   * Used by blackout, NoCue, stopActiveCue(), and shutdown(). Primary-to-primary transitions stop
   * the previous primary and the secondary inline, not via this method.
   */
  private stopCurrentCue(): void {
    const primary = this.currentPrimaryCue
    if (primary) {
      this.stopStep('stopping the primary cue', () => primary.onStop?.(this._sequencer))
      this.currentPrimaryCue = null
    }
    this.stopStep('stopping the secondary cue', () => this.stopSecondaryCue())
    this.stopStep('stopping the strobe', () => this.stopActiveStrobe())
    this.stopStep('stopping star power', () => this.stopStarPower())
    this.stopStep('stopping motion', () => this.motionCoordinator.stop())
    this.stopStep('clearing the motion cue', () => this.applyMotionCue(null))
  }

  /** Runs one step of a stop. A step that throws is logged and the steps after it still run. */
  private stopStep(what: string, step: () => void): void {
    runStopStep(log, what, step)
  }

  /** Empties the secondary slot before stopping its cue, so a stop that throws leaves it empty. */
  private stopSecondaryCue(): void {
    const secondary = this.currentSecondaryCue
    this.currentSecondaryCue = null
    this.currentSecondaryType = null
    secondary?.onStop?.(this._sequencer)
  }

  /**
   * A primary look playing ends the secondary overlay, which runs only while the chart calls its
   * cue type, and ends the selection's hold on that cue type.
   */
  private endSecondaryForLook(): void {
    if (!this.currentSecondaryCue) return
    this.stopStep('stopping the secondary cue', () => this.stopSecondaryCue())
    this.registry.slotStopped('secondary')
  }

  /** The cue type outlived its lifetime, so its next pick avoids the group it holds. */
  public expireCueSelection(cueType: CueType): void {
    this.registry.expireCueSelection(cueType)
  }

  /**
   * Stops the active cue and lets go of the look hold. Used by the Test page, the simulations and a
   * fault.
   */
  public stopActiveCue(): void {
    this.lookHold.clear()
    this.stopCurrentCue()
  }

  /**
   * Lets go of the look hold and leaves the cue running. Used when a test starts, so the strobe it
   * dispatches is not held back by the look the last test left.
   */
  public releaseLookHold(): void {
    this.lookHold.clear()
  }

  public handleKeyframe(): void {
    this._sequencer.onKeyframe()
  }

  public async handleCueDefault(parameters: CueData): Promise<void> {
    await this.handleCue(CueType.Default, parameters)
  }

  /**
   * Clean up resources and stop any executing cue.
   *
   * Node cue instances are singletons held by the domain's `CueRegistry`, so they are not
   * literally destroyed when this handler tears down; the same instances are reused
   * by the next handler. We call `onStop` for this rig so its `CueSession` is reset
   * (`cueStartedFired` cleared, engine nulled) and the next activation can fire
   * `cue-started` from a clean state.
   */
  public shutdown(): void {
    // The hold lets go first, so a cue that fails to stop leaves no claim on the shared state.
    this.lookHold.clear()
    this.stopCurrentCue()
    this.unsubscribeMotionWipe()
    this.unsubscribeStrobeGate()
    this.unsubscribeEffectApplied()
    this.unsubscribeSongEvent()
    // End any open song on the registry so once-per-song and motion locks never survive a teardown.
    // This is the single owner of song-end on teardown, covering every path that disposes a handler
    // (coordinator clear, RigChain.dispose). Both calls are idempotent.
    this.registry.onSongEnd()
    this.registry.onMotionSongEnd()
    this.removeAllListeners()
  }
}

export { CueHandler, CueType }
