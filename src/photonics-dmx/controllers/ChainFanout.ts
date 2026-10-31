import { AudioMotionCueRef } from '../cues/types/audioCueTypes'
import { AudioConfig, AudioLightingData } from '../listeners/Audio/AudioTypes'
import { CueData, CueType, DrumNoteType, InstrumentNoteType } from '../cues/types/cueTypes'
import type { CueRuntime } from '../cueHandlers/CueRuntime'
import { Rb3MenuCueDispatch } from '../cueHandlers/Rb3MenuCueHandler'
import { RigClaimState } from '../cueHandlers/RigClaimState'
import type { SongEventCondition } from './sequencer/interfaces'
import { RigChain } from './RigChain'
import { StrobeStateManager, type StrobeOutputGate } from './StrobeStateManager'
import { ChainCueRuntime } from './ChainCueRuntime'
import { OutputPacing } from './outputPacing'
import { forEachRig, RigCueFailures } from './forEachRig'
import type { NetCueMode } from '../cues/types/nodeCueTypes'
import type { MotionCueChangePayload } from '../../shared/ipc/common'
import type { AudioSlotAssignment } from '../cueHandlers/AudioCueHandler'

/** What a domain reports while no motion cue runs on it. */
function noMotionCue(): MotionCueChangePayload {
  return { ref: null, source: 'cleared', manualFallback: false }
}

/**
 * Listener / processor surface that dispatches the same incoming event to every active rig
 * chain's matching cue handler. The cue resolution itself happens per chain — same cue
 * definition, but each chain's handler runs the cue against its own sequencer and light
 * manager, so the cue scales to the rig it lives on.
 *
 * Implements {@link CueRuntime} (the contract `YargNetworkListener` consumes) and
 * {@link Rb3MenuCueDispatch} (the contract the RB3 StageKit processor consumes) directly.
 * Audio is exposed via a dedicated set of `audio*` methods because the `AudioCueHandler`
 * surface is broader than the cue-handler interface the YARG side uses.
 *
 * Chains without a handler for a given event class (e.g. a chain whose YARG listener hasn't
 * been enabled yet) are skipped silently for that event. A rig that throws is logged while the
 * others still get the event.
 *
 * While the input hold is on, every input's dispatch is dropped here, in the net domain runtimes
 * and in the processors that read {@link inputsHeld}. Stops, clears and the blackout still pass.
 */
export class ChainFanout implements CueRuntime, Rb3MenuCueDispatch {
  private chains: RigChain[] = []
  private readonly audioFailures = new RigCueFailures()
  /** The strobe slot every chain's cue handlers set and the publisher reads. */
  public readonly strobeState: StrobeStateManager
  /** Whether any chain's star power overlay shows, which the accessory triggers follow. */
  public readonly starPowerShows = new RigClaimState()
  /**
   * Whether a chart blackout or the Fallback holds any chain's look, which the accessory triggers
   * follow.
   */
  public readonly lookHeld = new RigClaimState()
  /** The rates the publisher and the wire outputs send the chains at. */
  public readonly outputPacing = new OutputPacing()

  /**
   * `strobeGate` is the master output's Strobes Disabled switch, which every input obeys.
   * `inputHold` reports whether input dispatch is held, which the app ties to a held fault.
   */
  constructor(
    strobeGate: StrobeOutputGate | null = null,
    private readonly inputHold: () => boolean = () => false,
  ) {
    this.strobeState = new StrobeStateManager(strobeGate)
  }

  /** Whether input dispatch is held, so no input reaches a sequencer. */
  public inputsHeld(): boolean {
    return this.inputHold()
  }

  public setChains(chains: RigChain[]): void {
    this.chains = chains
  }

  public getChains(): RigChain[] {
    return this.chains
  }

  /** The chain whose handlers speak for a domain: the one marked primary, else the first. */
  public getPrimaryChain(): RigChain | null {
    return this.chains.find((c) => c.isPrimary) ?? this.chains[0] ?? null
  }

  /** The motion cue a net domain runs, as its handler on the primary chain reports it. */
  public runningMotionCue(domain: NetCueMode): MotionCueChangePayload {
    return this.getPrimaryChain()?.cueHandlers[domain]?.getRunningMotionCue() ?? noMotionCue()
  }

  /** The motion cue the audio input runs, as its handler on the primary chain reports it. */
  public audioRunningMotionCue(): MotionCueChangePayload {
    return this.getPrimaryChain()?.audioCueHandler?.getRunningMotionCue() ?? noMotionCue()
  }

  // ── Game domains (CueRuntime) ────────────────────────────────────────────────────────
  //
  // One runtime per net domain, each fanning to that domain's handler slot on every chain.
  // The fanout itself implements CueRuntime for the YARG domain, which is what the YARG
  // network listener and the simulation paths consume.

  private readonly runtimes: Record<NetCueMode, ChainCueRuntime> = {
    yarg: new ChainCueRuntime(this, 'yarg'),
    rb3: new ChainCueRuntime(this, 'rb3'),
  }

  /** The dispatch surface for one net domain. */
  public cueRuntime(domain: NetCueMode): ChainCueRuntime {
    return this.runtimes[domain]
  }

  public notifySongStart(): void {
    this.runtimes.yarg.notifySongStart()
  }

  public notifySongEnd(): void {
    this.runtimes.yarg.notifySongEnd()
  }

  public handleBeat(): void {
    this.runtimes.yarg.handleBeat()
  }

  public handleMeasure(): void {
    this.runtimes.yarg.handleMeasure()
  }

  public handleKeyframeFirst(): void {
    this.runtimes.yarg.handleKeyframeFirst()
  }

  public handleKeyframeNext(): void {
    this.runtimes.yarg.handleKeyframeNext()
  }

  public handleKeyframePrevious(): void {
    this.runtimes.yarg.handleKeyframePrevious()
  }

  public async handleCue(cueType: CueType, parameters: CueData): Promise<void> {
    await this.runtimes.yarg.handleCue(cueType, parameters)
  }

  public handleDrumNote(noteType: DrumNoteType, data: CueData): void {
    this.runtimes.yarg.handleDrumNote(noteType, data)
  }

  public handleGuitarNote(noteType: InstrumentNoteType, data: CueData): void {
    this.runtimes.yarg.handleGuitarNote(noteType, data)
  }

  public handleBassNote(noteType: InstrumentNoteType, data: CueData): void {
    this.runtimes.yarg.handleBassNote(noteType, data)
  }

  public handleKeysNote(noteType: InstrumentNoteType, data: CueData): void {
    this.runtimes.yarg.handleKeysNote(noteType, data)
  }

  public handleVocalNote(data: CueData): void {
    this.runtimes.yarg.handleVocalNote(data)
  }

  public stopActiveStrobe(): void {
    this.runtimes.yarg.stopActiveStrobe()
  }

  public stopStarPower(): void {
    this.runtimes.yarg.stopStarPower()
  }

  public resetSessionState(): void {
    this.runtimes.yarg.resetSessionState()
  }

  /** Advance every chain's action-timing waits gated on a song-event condition (RB3 led/fog edges).
   *  Goes straight to each sequencer - the condition is already resolved, so no cue handler is needed. */
  public handleSongEvent(condition: SongEventCondition): void {
    if (this.inputsHeld()) return
    forEachRig(this.chains, 'handling a song event', (c) => c.sequencer.handleSongEvent(condition))
  }

  public requestMotionRepick(): void {
    this.runtimes.yarg.requestMotionRepick()
  }

  public expireCueSelection(cueType: CueType): void {
    this.runtimes.yarg.expireCueSelection(cueType)
  }

  // ── Audio ─────────────────────────────────────────────────────────────────────────────

  public audioSetMotionEnabled(enabled: boolean): void {
    forEachRig(this.chains, 'switching motion', (c) => c.audioCueHandler?.setMotionEnabled(enabled))
  }

  public audioSetManualMotionRef(ref: AudioMotionCueRef | null): void {
    forEachRig(this.chains, 'setting the manual motion cue', (c) =>
      c.audioCueHandler?.setManualMotionRef(ref),
    )
  }

  public audioResetMotionTracking(): void {
    forEachRig(this.chains, 'resetting motion tracking', (c) =>
      c.audioCueHandler?.resetMotionTracking(),
    )
  }

  public audioIsMotionLayerEnabled(): boolean {
    // Motion-enabled state is identical across chains (set by the same call). Read off the
    // first chain that has a handler; default to true if no audio handlers exist.
    for (const c of this.chains) {
      if (c.audioCueHandler) return c.audioCueHandler.isMotionLayerEnabled()
    }
    return true
  }

  /** Whether any rig's audio handler holds the strobe slot with a strobe cue. */
  public audioHoldsStrobe(): boolean {
    return this.chains.some((c) => c.audioCueHandler?.holdsStrobe() === true)
  }

  public audioSyncSlots(slots: AudioSlotAssignment): void {
    if (this.inputsHeld()) return
    // One token per call, so every chain applies the same motion decision.
    const dispatchToken = {}
    forEachRig(this.chains, 'syncing the audio cue slots', (c) =>
      c.audioCueHandler?.syncSlots(slots, dispatchToken),
    )
  }

  public async audioHandleData(
    audioData: AudioLightingData,
    config: AudioConfig,
    slots: AudioSlotAssignment,
    enabledBandCount: number,
  ): Promise<void> {
    if (this.inputsHeld()) return
    const dispatchToken = {}
    const rigs = this.chains.flatMap((c) =>
      c.audioCueHandler ? [{ rigId: c.rigId, handler: c.audioCueHandler }] : [],
    )
    const results = await Promise.allSettled(
      rigs.map(({ handler }) =>
        handler.handleAudioData(audioData, config, slots, enabledBandCount, dispatchToken),
      ),
    )
    // Keyed on the primary, so a failure logs once while the secondary and strobe slots change.
    const cues = `audio cues with primary ${slots.primary}`
    results.forEach((result, index) => this.audioFailures.settle(rigs[index].rigId, cues, result))
  }

  public audioStop(): void {
    forEachRig(this.chains, 'stopping audio', (c) => c.audioCueHandler?.stop())
  }

  public audioClearCurrentCue(): void {
    forEachRig(this.chains, 'clearing the audio cue', (c) => c.audioCueHandler?.clearCurrentCue())
  }

  /** Destroys every chain's audio handler and drops it from its chain, even when destroy throws. */
  public audioDestroy(): void {
    forEachRig(this.chains, 'destroying the audio handler', (c) => {
      const handler = c.audioCueHandler
      c.audioCueHandler = null
      handler?.destroy()
    })
  }

  /** Notify every chain's sequencer of an incoming beat (audio path triggers this when a
   *  beat is detected in the audio frame). */
  public audioOnBeat(): void {
    if (this.inputsHeld()) return
    forEachRig(this.chains, 'handling a beat', (c) => c.sequencer.onBeat())
  }

  /** Remove a layered effect from every chain's sequencer. Used by the audio processor to
   *  clean up frequency-band layers when audio stops. */
  public audioRemoveEffectByLayer(layer: number, shouldRemoveTransitions = false): void {
    forEachRig(this.chains, 'removing a layer', (c) =>
      c.sequencer.removeEffectByLayer(layer, shouldRemoveTransitions),
    )
  }

  // ── Direct-sequencer fanout (used by simulation / test-effect paths) ─────────────────
  //
  // These methods bypass the cue handler and drive each chain's sequencer directly, so they
  // serve every domain. They exist because the simulation IPC path ticks the primary sequencer
  // (e.g. `lighting.onBeat()`) without going through a handler; the fanout offers a
  // direct-sequencer surface that mirrors the audio path's `audioOnBeat` / `audioRemove*`.

  public onBeat(): void {
    if (this.inputsHeld()) return
    forEachRig(this.chains, 'handling a beat', (c) => c.sequencer.onBeat())
  }

  public onMeasure(): void {
    if (this.inputsHeld()) return
    forEachRig(this.chains, 'handling a measure', (c) => c.sequencer.onMeasure())
  }

  public onKeyframe(): void {
    if (this.inputsHeld()) return
    forEachRig(this.chains, 'handling a keyframe', (c) => c.sequencer.onKeyframe())
  }

  /** Schedule the next-frame pan/tilt clear on every chain's sequencer. Used when a motion
   *  cue stops without a replacement so fixtures fall back to their home position. */
  public schedulePanTiltClear(): void {
    forEachRig(this.chains, 'scheduling the pan/tilt clear', (c) =>
      c.sequencer.schedulePanTiltClear(),
    )
  }

  /** Cancel a pending pan/tilt clear on every chain's sequencer. Used when a new motion
   *  cue starts before the deferred clear fires. */
  public cancelPanTiltClear(): void {
    forEachRig(this.chains, 'cancelling the pan/tilt clear', (c) =>
      c.sequencer.cancelPanTiltClear(),
    )
  }

  /** Stop the currently-active cue for one domain on every chain's handler (no-op for chains
   *  without a handler attached). Mirrors `CueHandler.stopActiveCue`. */
  public stopActiveCue(domain: NetCueMode = 'yarg'): void {
    forEachRig(this.chains, 'stopping the active cue', (c) =>
      c.cueHandlers[domain]?.stopActiveCue(),
    )
  }

  /** Let go of the look hold for one domain on every chain's handler (no-op for chains without a
   *  handler attached). Mirrors `CueHandler.releaseLookHold`. */
  public releaseLookHold(domain: NetCueMode = 'yarg'): void {
    forEachRig(this.chains, 'releasing the look hold', (c) =>
      c.cueHandlers[domain]?.releaseLookHold(),
    )
  }

  /**
   * Shut down and drop every chain's handler for one domain. A chain whose handler throws on
   * shutdown is logged and loses its handler all the same.
   */
  public dropCueHandlers(domain: NetCueMode): void {
    forEachRig(this.chains, 'dropping its cue handler', (c) => {
      const handler = c.cueHandlers[domain]
      c.cueHandlers[domain] = null
      handler?.shutdown()
    })
  }

  /**
   * Blackout every chain's sequencer at once, so every rig fades together. Resolves when every
   * fade has settled, and an error on one chain does not block the others.
   */
  public async blackout(durationMs: number): Promise<void> {
    await Promise.allSettled(this.chains.map((c) => c.sequencer.blackout(durationMs)))
  }

  /**
   * Mute / unmute the DMX lights on every chain with a held occluding overlay.
   *
   * Unlike a blackout this leaves the running cue alone: it keeps advancing on its own layers and
   * reappears at its natural state the instant the overlay is released. The overlay is owned by each
   * sequencer's system-effects controller rather than submitted as an ordinary effect, so it sits
   * above every cue layer and survives the blackout paths that wipe layers underneath it.
   */
  public muteLighting(on: boolean): void {
    forEachRig(this.chains, 'muting the lights', (c) => c.sequencer.holdOcclusion(on))
  }

  // ── RB3 menu (Rb3MenuCueDispatch) ─────────────────────────────────────────────────────

  public playMenuFrame(): void {
    if (this.inputsHeld()) return
    forEachRig(this.chains, 'playing the menu frame', (c) => c.rb3MenuCueHandler?.playMenuFrame())
  }

  public clear(): void {
    forEachRig(this.chains, 'clearing the menu', (c) => c.rb3MenuCueHandler?.clear())
  }
}
