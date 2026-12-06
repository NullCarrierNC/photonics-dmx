import equal from 'fast-deep-equal'
import type {
  AccessoryKeyBinding,
  AccessoryTrigger,
  DmxAccessory,
  TriggeredAccessory,
} from '../types/accessories'
import { isCueType, startsLook, type CueData, type CueType } from '../cues/types/cueTypes'
import type { AccessoryOutputState } from './AccessoryOutputState'
import type { MasterOutputState } from './MasterOutputState'
import { monotonicNowMs } from '../../shared/time'
import { beatDurationMs } from '../helpers/tempo'

type TimerHandle = ReturnType<typeof setTimeout>

export interface AccessoryTimers {
  now(): number
  setTimer(cb: () => void, ms: number): TimerHandle
  clearTimer(handle: TimerHandle): void
}

const REAL_TIMERS: AccessoryTimers = {
  now: () => monotonicNowMs(),
  setTimer: (cb, ms) => setTimeout(cb, ms),
  clearTimer: (handle) => clearTimeout(handle),
}

type AccessoryPhase = 'idle' | 'firing' | 'cooldown'

/** How many beats one bonus effect call from the game keeps the bonus on. */
const BONUS_HOLD_BEATS = 4

/** Whether a trigger lists the lighting cue. */
function listsCue(trigger: AccessoryTrigger, cue: CueType): boolean {
  return trigger.type === 'cue-types' && trigger.cueTypes.includes(cue)
}

/** What the DMX Setup page shows for one accessory. */
export interface AccessoryStateView {
  id: string
  phase: AccessoryPhase
  /** Until the burst or cooldown ends. 0 while idle. */
  remainingMs: number
}

/**
 * What holds a burst on: fog, a strobe, the bonus effect, star power or a listed lighting cue for
 * as long as the game holds it, a held key, by its index in the accessory's triggers, or the held
 * Test button.
 */
type Holder = 'fog' | 'strobe' | 'bonus' | 'star-power' | 'cue' | `key:${number}` | 'test'

/** Whether a game trigger or a key or the Test button started a burst. */
type BurstOrigin = 'game' | 'manual'

interface Entry {
  accessory: TriggeredAccessory
  phase: AccessoryPhase
  /** The sources holding a firing burst on. Null while it runs to its max duration. */
  holders: Set<Holder> | null
  /** What started the firing burst. A key or the Test button joining a game burst makes it manual. */
  origin: BurstOrigin
  until: number
  timer: TimerHandle | null
}

export interface AccessoryRuntimeDeps {
  output: Pick<AccessoryOutputState, 'getAccessories' | 'setFiring' | 'subscribe'>
  master: Pick<MasterOutputState, 'isAccessoriesOutputEnabled' | 'isBlackoutActive' | 'subscribe'>
  /** Whether YARG, RB3E or audio is enabled. Simulations are refused while one is. */
  liveInputEnabled(): boolean
  /** Whether a held fault holds every input. */
  inputsHeld(): boolean
  /** Whether the DMX Console holds the wire, open or opening. */
  consoleHoldsWire(): boolean
  onStatesChanged(states: AccessoryStateView[]): void
  timers?: AccessoryTimers
}

export type AccessoryTestResult = { success: true } | { success: false; error: string }

/**
 * Turns game, strobe, key and Test button triggers into accessory bursts, each capped at the
 * accessory's max duration and followed by its cooldown. A burst held by fog, a strobe, the bonus
 * effect, star power, a lighting cue, a held key or the held Test button ends early once every
 * source holding it has let go, and a source still on when the cap runs out fires nothing more
 * until it goes off and on again. A lighting cue lets go when the look changes to a cue the
 * accessory does not list, the Fallback look included. A bonus effect call keeps the bonus on for
 * four beats at the frame's tempo, and a call while it is on changes nothing. A chart blackout or
 * the Fallback holding the look refuses a call and ends the bonus, and holds star power off until
 * the first frame after it lets go. A burst the game started ends when the game goes quiet or its
 * session ends, and one a key or the Test button started or joined runs on.
 *
 * Game triggers fire only while a live input runs, which is never while a simulation does. The
 * Accessories gate, blackout and the DMX Console holding the wire refuse every fire and end every
 * burst, and a cooldown keeps counting through them, and through an edit or an enable toggle of the
 * accessory. A held fault refuses every fire, keys and the Test button included.
 */
export class AccessoryRuntime {
  private readonly timers: AccessoryTimers
  private entries = new Map<string, Entry>()
  /** When each accessory a list edit replaced or removed during a burst or cooldown may fire again. */
  private readonly cooldownsLeft = new Map<string, number>()
  private list: readonly DmxAccessory[] = []
  private yargFog = false
  private yargBonus = false
  /** The hold of the call that turned the bonus on. Null while the bonus is off. */
  private bonusHold: TimerHandle | null = null
  private yargCue: CueType | null = null
  private rb3Fog = false
  private strobe = false
  /** Whether the game reports any player's star power active. */
  private yargStarPower = false
  /** Whether star power holds its trigger: the game reports it and the look is not held. */
  private starPower = false
  /** Whether a chart blackout or the Fallback holds the look, refusing the bonus and star power. */
  private lookHeld = false
  private readonly unsubscribes: Array<() => void>

  constructor(private readonly deps: AccessoryRuntimeDeps) {
    this.timers = deps.timers ?? REAL_TIMERS
    this.syncList(false)
    this.unsubscribes = [
      deps.output.subscribe(() => this.syncList()),
      deps.master.subscribe(() => {
        if (!this.outputOpen()) this.endBursts()
      }),
    ]
  }

  public dispose(): void {
    for (const unsubscribe of this.unsubscribes) unsubscribe()
    this.stopAll()
  }

  public getStates(): AccessoryStateView[] {
    const now = this.timers.now()
    return [...this.entries.values()].map(({ accessory, phase, until }) => ({
      id: accessory.id,
      phase,
      remainingMs: phase === 'idle' ? 0 : Math.max(0, Math.round(until - now)),
    }))
  }

  /**
   * One YARG frame. Fog, any player's star power and a new lighting cue are taken on their edges,
   * and each rise of the bonus effect is one bonus call. A frame without per-player star power has
   * none active.
   */
  public observeCueFrame(frame: CueData): void {
    if (frame.trackMode === 'simulated') return
    if (frame.fogState !== this.yargFog) {
      this.yargFog = frame.fogState
      this.fogEdge(frame.fogState)
    }
    this.yargStarPower = frame.playerStarPower?.some((player) => player.isActive) ?? false
    this.syncStarPower()
    if (frame.bonusEffect !== this.yargBonus) {
      this.yargBonus = frame.bonusEffect
      if (frame.bonusEffect) this.bonusCalled(frame.beatsPerMinute)
    }
    const cue = frame.lightingCue
    if (
      typeof cue === 'string' &&
      isCueType(cue) &&
      startsLook(cue, frame.currentScene === 'Gameplay') &&
      cue !== this.yargCue
    ) {
      this.yargCue = cue
      this.release(
        (holder, accessory) =>
          holder === 'cue' && !accessory.triggers.some((t) => listsCue(t, cue)),
      )
      this.fireGame((t) => listsCue(t, cue), 'cue')
    }
  }

  /** The fog state each RB3E StageKit packet or menu leaves. */
  public observeRb3Fog(fog: boolean): void {
    if (fog === this.rb3Fog) return
    this.rb3Fog = fog
    this.fogEdge(fog)
  }

  /** Whether a strobe holds the strobe slot, on every change of the slot. */
  public strobeChanged(active: boolean): void {
    if (active === this.strobe) return
    this.strobe = active
    if (active) this.fireGame((t) => t.type === 'strobe', 'strobe')
    else this.release((holder) => holder === 'strobe')
  }

  /**
   * Whether a chart blackout or the Fallback holds the look, on every change. The bonus is
   * refused while it does, and a bonus already on ends. Star power lets go while it does, and fires
   * again on the first frame after it lets go that still reports star power. A hold that lets go
   * with no frame after it, as a cue handler shutting down does, fires nothing.
   */
  public lookHeldChanged(held: boolean): void {
    if (held === this.lookHeld) return
    this.lookHeld = held
    if (held) {
      this.clearBonus()
      this.release((holder) => holder === 'bonus')
      this.syncStarPower()
    }
  }

  /**
   * A key trigger's press or release. `trigger` is its index in the accessory's triggers, and an
   * edge whose binding is not that trigger's, from a list the sender had not caught up with, is
   * ignored.
   */
  public keyEdge(
    id: string,
    trigger: number,
    binding: AccessoryKeyBinding,
    edge: 'down' | 'up',
  ): void {
    const entry = this.entries.get(id)
    const key = entry?.accessory.triggers[trigger]
    if (!entry || key?.type !== 'key' || !equal(key.binding, binding)) return
    if (edge === 'up') {
      this.letGo(entry, (holder) => holder === `key:${trigger}`)
      return
    }
    if (!this.outputOpen() || this.deps.inputsHeld()) return
    this.fire(entry, key.mode === 'while-held' ? `key:${trigger}` : null, 'manual')
  }

  /**
   * The Test button's press or release. A press fires one accessory while the button is held, up to
   * its max duration, as a while-held key would.
   */
  public test(id: string, edge: 'down' | 'up'): AccessoryTestResult {
    const entry = this.entries.get(id)
    if (edge === 'up') {
      if (entry) this.letGo(entry, (holder) => holder === 'test')
      return { success: true }
    }
    if (!entry)
      return { success: false, error: 'That accessory has no triggers or is not enabled.' }
    if (this.deps.master.isBlackoutActive()) {
      return { success: false, error: 'Blackout is on, so no accessory can fire.' }
    }
    if (!this.deps.master.isAccessoriesOutputEnabled()) {
      return { success: false, error: 'Accessories are disabled in Global Output.' }
    }
    if (this.deps.consoleHoldsWire()) {
      return {
        success: false,
        error: 'The DMX Console holds the output, so no accessory can fire.',
      }
    }
    if (this.deps.inputsHeld()) {
      return {
        success: false,
        error: 'The lighting controllers stopped after an error, so no accessory can fire.',
      }
    }
    if (entry.phase === 'cooldown') {
      return { success: false, error: `${entry.accessory.name} is cooling down.` }
    }
    this.fire(entry, 'test', 'manual')
    return { success: true }
  }

  /**
   * Forgets the game state a stopped input or a quit game left, so its next session starts from fog
   * off, and ends every burst the game started.
   */
  public resetGameState(): void {
    this.forgetGameState()
    this.endGameBursts()
  }

  /**
   * The game went quiet, so the fog, bonus effect, star power and lighting cue it held are off
   * until it reports them again, and every burst it started ends.
   */
  public gameWentQuiet(): void {
    this.forgetGameState()
    this.endGameBursts()
  }

  /** Takes the DMX Console opening or closing, ending every burst once it holds the wire. */
  public consoleChanged(): void {
    if (!this.outputOpen()) this.endBursts()
  }

  /** Ends every burst and cooldown and the bonus, for a restart, a held fault or a dispose. */
  public stopAll(): void {
    this.endBursts(true)
  }

  /**
   * Ends every burst and turns the bonus off, for a gate, a blackout or the console, without
   * starting a cooldown. A running cooldown keeps counting unless `cooldowns` ends it too.
   */
  private endBursts(cooldowns = false): void {
    this.clearBonus()
    if (cooldowns) this.cooldownsLeft.clear()
    let changed = false
    for (const entry of this.entries.values()) {
      if (entry.phase === 'idle' || (entry.phase === 'cooldown' && !cooldowns)) continue
      this.clearTimer(entry)
      if (entry.phase === 'firing') this.deps.output.setFiring(entry.accessory.id, false)
      entry.phase = 'idle'
      entry.holders = null
      changed = true
    }
    if (changed) this.announce()
  }

  /**
   * Ends every burst the game started, whatever holds it, and lets go of the fog, bonus effect,
   * star power and lighting cue holding a manual one.
   */
  private endGameBursts(): void {
    this.release(
      (holder) =>
        holder === 'fog' || holder === 'bonus' || holder === 'star-power' || holder === 'cue',
    )
    for (const entry of this.entries.values()) {
      if (entry.origin === 'game') this.end(entry)
    }
  }

  private outputOpen(): boolean {
    return (
      this.deps.master.isAccessoriesOutputEnabled() &&
      !this.deps.master.isBlackoutActive() &&
      !this.deps.consoleHoldsWire()
    )
  }

  /** Whether a game trigger may fire now: the output is open and a live input runs unheld. */
  private gameMayFire(): boolean {
    return this.outputOpen() && this.deps.liveInputEnabled() && !this.deps.inputsHeld()
  }

  /** Turns off the fog, bonus effect, star power and lighting cue the game reported. */
  private forgetGameState(): void {
    this.yargFog = false
    this.yargBonus = false
    this.clearBonus()
    this.yargCue = null
    this.rb3Fog = false
    this.yargStarPower = false
    this.starPower = false
  }

  /**
   * Fires star power when the game reports it outside a look hold, and lets go when the game stops
   * reporting it or the look is held.
   */
  private syncStarPower(): void {
    const on = this.yargStarPower && !this.lookHeld
    if (on === this.starPower) return
    this.starPower = on
    if (on) this.fireGame((t) => t.type === 'star-power', 'star-power')
    else this.release((holder) => holder === 'star-power')
  }

  private fogEdge(on: boolean): void {
    if (on) this.fireGame((t) => t.type === 'fog', 'fog')
    else this.release((holder) => holder === 'fog')
  }

  /**
   * A bonus call turns the bonus on for four beats at `bpm`, unless it is already on, the look is
   * held or a game trigger may not fire now.
   */
  private bonusCalled(bpm: number): void {
    if (this.bonusHold !== null || this.lookHeld || !this.gameMayFire()) return
    const holdMs = BONUS_HOLD_BEATS * beatDurationMs(bpm)
    this.bonusHold = this.timers.setTimer(() => {
      this.bonusHold = null
      this.release((holder) => holder === 'bonus')
    }, holdMs)
    this.fireGame((t) => t.type === 'bonus-effect', 'bonus')
  }

  /** Turns the bonus off without letting go of what it holds. */
  private clearBonus(): void {
    if (this.bonusHold !== null) this.timers.clearTimer(this.bonusHold)
    this.bonusHold = null
  }

  /** Fires every accessory with a matching trigger, if a game trigger may fire now. */
  private fireGame(
    matches: (trigger: AccessoryTrigger) => boolean,
    holder: Holder | null = null,
  ): void {
    if (!this.gameMayFire()) return
    for (const entry of this.entries.values()) {
      if (entry.accessory.triggers.some(matches)) this.fire(entry, holder, 'game')
    }
  }

  /**
   * Starts a burst, held by `holder` or run to the max duration when there is none. A trigger
   * arriving during a burst joins it: a holder holds it too, and a one-shot runs it to the max
   * duration.
   */
  private fire(entry: Entry, holder: Holder | null, origin: BurstOrigin): void {
    if (entry.phase === 'firing') {
      if (holder === null) entry.holders = null
      else entry.holders?.add(holder)
      if (origin === 'manual') entry.origin = 'manual'
      return
    }
    if (entry.phase !== 'idle') return
    entry.phase = 'firing'
    entry.holders = holder === null ? null : new Set([holder])
    entry.origin = origin
    entry.until = this.timers.now() + entry.accessory.maxDurationMs
    entry.timer = this.timers.setTimer(() => this.end(entry), entry.accessory.maxDurationMs)
    this.deps.output.setFiring(entry.accessory.id, true)
    this.announce()
  }

  private release(letsGo: (holder: Holder, accessory: TriggeredAccessory) => boolean): void {
    for (const entry of this.entries.values()) {
      this.letGo(entry, (holder) => letsGo(holder, entry.accessory))
    }
  }

  /** Drops the holders `letsGo` picks from a held burst, ending it once none hold it. */
  private letGo(entry: Entry, letsGo: (holder: Holder) => boolean): void {
    const holders = entry.holders
    if (entry.phase !== 'firing' || holders === null) return
    for (const holder of holders) {
      if (letsGo(holder)) holders.delete(holder)
    }
    if (holders.size === 0) this.end(entry)
  }

  /** Ends a burst, into the cooldown when the accessory has one. */
  private end(entry: Entry): void {
    if (entry.phase !== 'firing') return
    this.clearTimer(entry)
    this.deps.output.setFiring(entry.accessory.id, false)
    entry.holders = null
    entry.phase = 'idle'
    this.cool(entry, entry.accessory.cooldownMs)
    this.announce()
  }

  /** Puts an idle entry into a cooldown of `ms`, if there is one to run. */
  private cool(entry: Entry, ms: number): void {
    if (ms <= 0) return
    entry.phase = 'cooldown'
    entry.until = this.timers.now() + ms
    entry.timer = this.timers.setTimer(() => {
      entry.timer = null
      entry.phase = 'idle'
      this.announce()
    }, ms)
  }

  /**
   * Lets go of an entry the list replaced or removed, turning it off if it still fires. The
   * cooldown it was in, or the one its burst would have started, waits for the accessory's id.
   */
  private drop(entry: Entry): void {
    this.clearTimer(entry)
    const now = this.timers.now()
    let until = 0
    if (entry.phase === 'cooldown') until = entry.until
    if (entry.phase === 'firing') {
      this.deps.output.setFiring(entry.accessory.id, false)
      until = now + entry.accessory.cooldownMs
    }
    if (until > now) this.cooldownsLeft.set(entry.accessory.id, until)
  }

  /** A new entry, in whatever is left of the cooldown a dropped one with its id was owed. */
  private newEntry(accessory: TriggeredAccessory): Entry {
    const entry: Entry = {
      accessory,
      phase: 'idle',
      holders: null,
      origin: 'game',
      until: 0,
      timer: null,
    }
    const until = this.cooldownsLeft.get(accessory.id)
    this.cooldownsLeft.delete(accessory.id)
    if (until !== undefined) this.cool(entry, until - this.timers.now())
    return entry
  }

  private clearTimer(entry: Entry): void {
    if (entry.timer !== null) this.timers.clearTimer(entry.timer)
    entry.timer = null
  }

  /**
   * Follows the output state's triggered accessories. One saved unchanged keeps its burst, and one
   * that changed or went stops, and starts over idle once the cooldown it was owed has run. A fixed
   * value accessory has nothing to fire.
   */
  private syncList(announce = true): void {
    const list = this.deps.output.getAccessories()
    if (list === this.list) return
    this.list = list
    const next = new Map<string, Entry>()
    for (const accessory of list) {
      if (accessory.type !== 'triggered') continue
      const kept = this.entries.get(accessory.id)
      if (kept && equal(kept.accessory, accessory)) {
        next.set(accessory.id, kept)
        continue
      }
      if (kept) this.drop(kept)
      next.set(accessory.id, this.newEntry(accessory))
    }
    for (const [id, entry] of this.entries) {
      if (!next.has(id)) this.drop(entry)
    }
    this.entries = next
    if (announce) this.announce()
  }

  private announce(): void {
    this.deps.onStatesChanged(this.getStates())
  }
}
