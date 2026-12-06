import {
  isStarPowerActive,
  starPowerEdges,
  type CueData,
  type StarPowerEvent,
} from '../cues/types/cueTypes'
import type { INetCue } from '../cues/interfaces/INetCue'
import type { ILightingController } from '../controllers/sequencer/interfaces'
import type { RigClaimState } from './RigClaimState'

export interface StarPowerSlotDeps {
  sequencer: Pick<ILightingController, 'handleSongEvent'>
  /** Whether any rig's overlay shows a player's star power, which every rig's slot claims. */
  shows: RigClaimState
  /** Whether a chart blackout or the Fallback holds the look. */
  lookHeld: () => boolean
  /** The star power cue a frame plays, or null while no library has one. */
  resolve: (frame: CueData) => INetCue | null
  /** Runs a cue on the data, settling once its run ends. */
  run: (cue: INetCue, data: CueData) => Promise<void>
  /** Stops a cue and removes what it draws. */
  stop: (cue: INetCue) => void
}

/**
 * One rig's star power overlay and the star power events its cues see. A frame's events are worked
 * out once and reach the look's graph, the overlay's graph and the sequencer's waits on the same
 * frame.
 *
 * The overlay runs on every frame with a player's star power active and on the frame whose events
 * end the last one, and a chart blackout or the Fallback as the look holds it back. The frame a run
 * starts on carries no events, and the next frame carries an on event for every active player.
 */
export class StarPowerSlot {
  /** The running overlay, with a null cue while no library has one. Null while nothing runs. */
  private current: { cue: INetCue | null } | null = null
  /** The players the events last reached. */
  private reached: CueData['playerStarPower']
  /** The on events of the run that started last, which the next frame carries. */
  private owed: StarPowerEvent[] = []
  /** Events a look has carried that the waits have not had yet. */
  private unsent: StarPowerEvent[] = []

  constructor(private readonly deps: StarPowerSlotDeps) {}

  /** The events a look dispatch of `frame` carries. */
  public lookEvents(frame: CueData): StarPowerEvent[] {
    const events = this.advance(frame)
    this.unsent.push(...events)
    return events
  }

  /**
   * The star power dispatch of `frame`, with `data` as the overlay's cue data. The waits get the
   * frame's events once the overlay has run up to its first await, so an action it submits waiting
   * on one starts on this frame. Resolves true when the frame had a player active or an event.
   */
  public async dispatch(frame: CueData, data: CueData): Promise<boolean> {
    const held = this.deps.lookHeld()
    if (held) this.stop()
    this.unsent.push(...this.advance(frame))
    const events = this.unsent
    this.unsent = []
    const active = isStarPowerActive(frame)
    const overlay =
      !held && (active || (this.current !== null && events.length > 0))
        ? this.runOverlay(frame, data, events, active)
        : null
    this.deps.shows.set(this, active && Boolean(this.current?.cue))
    for (const event of events) this.deps.sequencer.handleSongEvent(event)
    await overlay
    return active || events.length > 0
  }

  /** Stops the overlay and removes what it draws, leaving the players the events reached alone. */
  public stop(): void {
    const cue = this.current?.cue
    this.current = null
    // The claim lets go first, so a cue that fails to stop leaves no claim on the shared state.
    this.deps.shows.set(this, false)
    if (cue) this.deps.stop(cue)
  }

  /** Forgets the players the events reached, so the next frame's events start from all off. */
  public clearEvents(): void {
    this.reached = undefined
    this.owed = []
    this.unsent = []
  }

  /**
   * Runs the overlay `frame` resolves to, starting it when nothing runs or another implementation
   * resolves. A start carries no events and owes the active players their on events.
   */
  private runOverlay(
    frame: CueData,
    data: CueData,
    events: StarPowerEvent[],
    active: boolean,
  ): Promise<void> | null {
    const cue = this.deps.resolve(frame)
    let carried = events
    if (this.current === null || this.current.cue !== cue) {
      this.stop()
      if (!active) return null
      this.current = { cue }
      this.owed = starPowerEdges(undefined, frame)
      carried = []
    }
    return cue ? this.deps.run(cue, { ...data, starPowerEvents: carried }) : null
  }

  /** Whether `frame` starts a run: a player is active, nothing runs and nothing holds it back. */
  private startsRun(frame: CueData): boolean {
    return this.current === null && isStarPowerActive(frame) && !this.deps.lookHeld()
  }

  /**
   * The events from the players last reached to `frame`'s, which `frame`'s players then are. A
   * frame that reports no players' star power, such as a simulated beat's, leaves them as they
   * were.
   */
  private advance(frame: CueData): StarPowerEvent[] {
    if (frame.playerStarPower === undefined) return []
    const previous = { playerStarPower: this.reached }
    this.reached = frame.playerStarPower
    if (this.startsRun(frame)) {
      this.owed = starPowerEdges(undefined, frame)
      return []
    }
    const events = [...this.owed, ...starPowerEdges(previous, frame)]
    this.owed = []
    return events
  }
}
