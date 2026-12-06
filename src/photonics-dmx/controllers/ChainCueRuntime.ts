import { CueData, CueType, DrumNoteType, InstrumentNoteType } from '../cues/types/cueTypes'
import type { NetCueMode } from '../cues/types/nodeCueTypes'
import type { CueRuntime } from '../cueHandlers/CueRuntime'
import type { CueHandler } from '../cueHandlers/CueHandler'
import type { SongEventCondition } from './sequencer/interfaces'
import { ChainFanout } from './ChainFanout'
import { forEachRig, RigCueFailures } from './forEachRig'

/**
 * Dispatch surface for one net domain, fanning each event to that domain's cue handler on every
 * rig chain. Each domain keeps its own handler slot, so a YARG runtime and an RB3 runtime drive the
 * same rigs without sharing cue state. Song-event edges go straight to each sequencer, since the
 * condition is already resolved and needs no handler.
 *
 * Chains without a handler for this domain are skipped silently, and a rig that throws is logged
 * while the others still get the event. While the fanout holds input dispatch, every event is
 * dropped and only the stops and the session reset reach the handlers.
 */
export class ChainCueRuntime implements CueRuntime {
  private readonly failures = new RigCueFailures()

  constructor(
    private readonly fanout: ChainFanout,
    private readonly domain: NetCueMode,
  ) {}

  /** The handlers an input event reaches: none while the fanout holds input dispatch. */
  private dispatchHandlers(): Array<{ rigId: string; handler: CueHandler }> {
    return this.fanout.inputsHeld() ? [] : this.rigHandlers()
  }

  /** This domain's handler on every chain that has one, with the rig it drives. */
  private rigHandlers(): Array<{ rigId: string; handler: CueHandler }> {
    const out: Array<{ rigId: string; handler: CueHandler }> = []
    for (const c of this.fanout.getChains()) {
      const handler = c.cueHandlers[this.domain]
      if (handler) out.push({ rigId: c.rigId, handler })
    }
    return out
  }

  public notifySongStart(): void {
    forEachRig(this.dispatchHandlers(), 'starting a song', ({ handler }) =>
      handler.notifySongStart(),
    )
  }

  public notifySongEnd(): void {
    forEachRig(this.dispatchHandlers(), 'ending a song', ({ handler }) => handler.notifySongEnd())
  }

  public handleBeat(): void {
    forEachRig(this.dispatchHandlers(), 'handling a beat', ({ handler }) => handler.handleBeat())
  }

  public handleMeasure(): void {
    forEachRig(this.dispatchHandlers(), 'handling a measure', ({ handler }) =>
      handler.handleMeasure(),
    )
  }

  public handleKeyframeFirst(): void {
    forEachRig(this.dispatchHandlers(), 'handling a keyframe', ({ handler }) =>
      handler.handleKeyframeFirst(),
    )
  }

  public handleKeyframeNext(): void {
    forEachRig(this.dispatchHandlers(), 'handling a keyframe', ({ handler }) =>
      handler.handleKeyframeNext(),
    )
  }

  public handleKeyframePrevious(): void {
    forEachRig(this.dispatchHandlers(), 'handling a keyframe', ({ handler }) =>
      handler.handleKeyframePrevious(),
    )
  }

  public async handleCue(cueType: CueType, parameters: CueData): Promise<void> {
    // One token per dispatch, so every chain's handler applies the same motion decision for it.
    // Fire all chain handlers concurrently; each chain awaits its own cue's effect chain.
    // Errors on any chain are isolated so a rig with an unloadable cue doesn't block siblings.
    const dispatchToken = {}
    const rigs = this.dispatchHandlers()
    const results = await Promise.allSettled(
      rigs.map(({ handler }) => handler.handleCue(cueType, parameters, dispatchToken)),
    )
    results.forEach((result, index) => this.failures.settle(rigs[index].rigId, cueType, result))
  }

  public stopActiveCue(): void {
    forEachRig(this.rigHandlers(), 'stopping the active cue', ({ handler }) =>
      handler.stopActiveCue(),
    )
  }

  public releaseLookHold(): void {
    forEachRig(this.rigHandlers(), 'releasing the look hold', ({ handler }) =>
      handler.releaseLookHold(),
    )
  }

  public stopActiveStrobe(): void {
    forEachRig(this.rigHandlers(), 'stopping the active strobe', ({ handler }) =>
      handler.stopActiveStrobe(),
    )
  }

  public stopStarPower(): void {
    forEachRig(this.rigHandlers(), 'stopping star power', ({ handler }) => handler.stopStarPower())
  }

  public resetSessionState(): void {
    forEachRig(this.rigHandlers(), 'resetting the session', ({ handler }) =>
      handler.resetSessionState(),
    )
  }

  public handleDrumNote(noteType: DrumNoteType, data: CueData): void {
    forEachRig(this.dispatchHandlers(), 'handling a drum note', ({ handler }) =>
      handler.handleDrumNote(noteType, data),
    )
  }

  public handleGuitarNote(noteType: InstrumentNoteType, data: CueData): void {
    forEachRig(this.dispatchHandlers(), 'handling a guitar note', ({ handler }) =>
      handler.handleGuitarNote(noteType, data),
    )
  }

  public handleBassNote(noteType: InstrumentNoteType, data: CueData): void {
    forEachRig(this.dispatchHandlers(), 'handling a bass note', ({ handler }) =>
      handler.handleBassNote(noteType, data),
    )
  }

  public handleKeysNote(noteType: InstrumentNoteType, data: CueData): void {
    forEachRig(this.dispatchHandlers(), 'handling a keys note', ({ handler }) =>
      handler.handleKeysNote(noteType, data),
    )
  }

  public handleVocalNote(data: CueData): void {
    forEachRig(this.dispatchHandlers(), 'handling a vocal note', ({ handler }) =>
      handler.handleVocalNote(data),
    )
  }

  public handleSongEvent(condition: SongEventCondition): void {
    if (this.fanout.inputsHeld()) return
    forEachRig(this.fanout.getChains(), 'handling a song event', (c) =>
      c.sequencer.handleSongEvent(condition),
    )
  }

  public expireCueSelection(cueType: CueType): void {
    forEachRig(this.dispatchHandlers(), 'expiring a cue', ({ handler }) =>
      handler.expireCueSelection(cueType),
    )
  }

  public requestMotionRepick(): void {
    const token = {}
    forEachRig(this.dispatchHandlers(), 'repicking motion', ({ handler }) =>
      handler.requestMotionRepick(token),
    )
  }
}
