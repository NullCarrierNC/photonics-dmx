import {
  CueData,
  CueType,
  STAR_POWER_PLAYERS,
  StrobeState,
  getCueTypeFromId,
  ledAggregateMask,
  type PostProcessing,
} from '../../photonics-dmx/cues/types/cueTypes'
import { sendToAllWindows } from '../utils/windowUtils'
import { RENDERER_RECEIVE } from '../../shared/ipcChannels'
import type { ChainFanout } from '../../photonics-dmx/controllers/ChainFanout'
import type { SongEventCondition } from '../../photonics-dmx/controllers/sequencer/interfaces'
import { createLogger } from '../../shared/logger'
import {
  NO_STAR_POWER,
  starPowerFields,
  starPowerPlayers,
  type StarPowerPlayers,
} from '../../photonics-dmx/sim/starPowerFrame'
import type { StarPowerRequest } from '../ipc/validation/cueValidation'
const log = createLogger('TestEffectRunner')

/** RB3 StageKit LED bank masks (each 8 bits) plus fog, as the simulator drives them. */
export interface Rb3LedState {
  red: number
  green: number
  blue: number
  yellow: number
  fog: boolean
}

const RB3_LED_OFF: Rb3LedState = { red: 0, green: 0, blue: 0, yellow: 0, fog: false }

export interface TestEffectRunnerContext {
  getChainFanout: () => ChainFanout
  ensureInitialized: () => Promise<void>
  /** The venue effect colouring output, so a dispatched frame reports what the rig is doing. */
  getVenuePostProcessing?: () => PostProcessing
}

/**
 * The per-domain cue plumbing the runner drives. The interval, CueData building, and blackout are
 * domain-agnostic; only which per-chain handler receives the cue (and stops) differs between YARG
 * and RB3, so those are injected.
 */
export interface TestCueDispatcher {
  /** Attach this domain's cue handlers to every active rig chain (idempotent). */
  ensureHandlers: () => void
  /** Dispatch one cue to this domain's per-chain handlers. */
  dispatch: (cue: CueType, data: CueData) => void
  /** Stop this domain's active cue on every chain (the runner handles blackout separately). */
  stopActiveCue: () => void
  /** Let go of this domain's look hold on every chain, leaving the active cue running. */
  releaseLookHold: () => void
  /** Dispatch an RB3 LED/fog edge (led-N / led-N-off / fog-on / fog-off) to this domain's
   *  song-event path. Only the RB3 dispatcher provides this; other domains omit it. */
  songEvent?: (condition: SongEventCondition) => void
  /** Stop this domain's star power overlay on every chain. Only the YARG dispatcher provides this. */
  stopStarPower?: () => void
}

/**
 * Runs test effects (interval-driven cue firing for UI preview). Every frame also goes to the star
 * power slot, and the frames run while a test cue does or a simulated player's star power is on.
 */
export class TestEffectRunner {
  private testEffectInterval: NodeJS.Timeout | null = null
  /** The test cue the frames dispatch, once its start has armed it. */
  private testCue: CueType | null = null
  /** Bumped by every start and stop, so only the latest start arms the interval once init lands. */
  private startGeneration = 0
  private testVenueSize: 'NoVenue' | 'Small' | 'Large' = 'Large'
  private testBpm = 120
  private effectId: string | null = null
  private testCueGroup: string | undefined = undefined
  private rb3LedState: Rb3LedState = { ...RB3_LED_OFF }
  private rb3LastColour = 'off'
  private starPower: StarPowerPlayers = NO_STAR_POWER

  constructor(
    private readonly ctx: TestEffectRunnerContext,
    private readonly dispatcher: TestCueDispatcher,
  ) {}

  /**
   * Set the simulated RB3 StageKit LED bank masks + fog. The next dispatched frame carries them as
   * `ledBanks`, and the aggregate/fog change emits led-N / led-N-off / fog edges through the
   * dispatcher's song-event path (mirroring the live processor), so both the always-active RB3 cue
   * and any led-N-event-driven cue respond.
   */
  public setRb3LedState(state: Rb3LedState): void {
    const before = {
      mask: ledAggregateMask({ ledBanks: this.rb3LedState }),
      fog: this.rb3LedState.fog,
    }
    const banks: Rb3LedState = {
      red: state.red & 0xff,
      green: state.green & 0xff,
      blue: state.blue & 0xff,
      yellow: state.yellow & 0xff,
      fog: state.fog,
    }
    // ledColor tracks a representative lit bank (the led-color cue-data); 'off' when dark.
    const lit = (['red', 'green', 'blue', 'yellow'] as const).find((c) => banks[c] !== 0)
    this.rb3LastColour = lit ?? 'off'
    this.rb3LedState = banks
    this.emitRb3Edges(before)
  }

  /**
   * Switches one simulated player's star power on or off, which every frame carries from then on
   * for the request's count of players in the song. A new count stops the overlay, so its next run
   * splits the rig for the new players. While no test cue runs, the request's venue, tempo and cue
   * group set the frames'. A switch sends a frame at once.
   */
  public setStarPower(
    request: Pick<
      StarPowerRequest,
      'player' | 'active' | 'players' | 'venueSize' | 'bpm' | 'cueGroup'
    >,
  ): void {
    const { player, active, players = STAR_POWER_PLAYERS.length } = request
    if (players !== this.starPower.length) this.dispatcher.stopStarPower?.()
    this.starPower = starPowerPlayers(players, (p) =>
      p === player ? active : this.starPower[p - 1] ?? false,
    )
    if (this.testCue === null) {
      this.testVenueSize = request.venueSize ?? 'Small'
      this.testBpm = request.bpm ?? 120
      this.testCueGroup = request.cueGroup
    }
    this.dispatcher.ensureHandlers()
    this.sendFrame()
    this.syncFrames()
  }

  private emitRb3Edges(before: { mask: number; fog: boolean }): void {
    if (!this.dispatcher.songEvent) return
    const after = ledAggregateMask({ ledBanks: this.rb3LedState })
    for (let i = 0; i < 8; i++) {
      const bit = 1 << i
      const was = (before.mask & bit) !== 0
      const now = (after & bit) !== 0
      if (now && !was) this.dispatcher.songEvent(`led-${i + 1}` as SongEventCondition)
      else if (was && !now) this.dispatcher.songEvent(`led-${i + 1}-off` as SongEventCondition)
    }
    if (this.rb3LedState.fog && !before.fog) this.dispatcher.songEvent('fog-on')
    else if (!this.rb3LedState.fog && before.fog) this.dispatcher.songEvent('fog-off')
  }

  public startTestEffect(
    effectId: string,
    venueSize?: 'NoVenue' | 'Small' | 'Large',
    bpm?: number,
    cueGroup?: string,
  ): void {
    log.info(
      `TestEffectRunner.startTestEffect effectId: ${effectId}, venueSize: ${venueSize}, BPM: ${bpm}, cueGroup: ${cueGroup ?? 'none'}`,
    )

    this.testCue = null
    this.dispatcher.releaseLookHold()
    this.syncFrames()
    const generation = ++this.startGeneration

    this.testVenueSize = venueSize ?? 'Large'
    this.testBpm = bpm ?? 120
    this.effectId = effectId
    this.testCueGroup = cueGroup
    log.info(`Set testVenueSize to: ${this.testVenueSize}, testBpm to: ${this.testBpm}`)

    this.ctx
      .ensureInitialized()
      .then(() => {
        // A later start or a stop supersedes this one while the init was pending.
        if (generation === this.startGeneration) {
          this.startInternal()
        }
      })
      .catch((error: unknown) => {
        log.error('Error during initialization:', error)
      })
  }

  /** Ends a running test effect without touching the rig, for a teardown disposing its chains. */
  public cancel(): void {
    this.startGeneration++
    this.testCue = null
    this.clearTestInterval()
    this.effectId = null
    this.testCueGroup = undefined
    this.rb3LedState = { ...RB3_LED_OFF }
    this.rb3LastColour = 'off'
    this.starPower = NO_STAR_POWER
  }

  public async stopTestEffect(): Promise<void> {
    const running = this.testEffectInterval !== null || this.effectId !== null
    this.cancel()
    if (!running) {
      return
    }

    // Stop the active cue on every chain's handler and blackout every chain's sequencer
    // (not just the primary). Without this, secondary rigs would stay lit at the last
    // test-effect frame after stop. Blackout is per-chain sequencer work shared across domains.
    const fanout = this.ctx.getChainFanout()
    this.dispatcher.stopActiveCue()
    await fanout.blackout(0)
  }

  private startInternal(): void {
    // Make sure every active rig chain has this domain's cue handler attached before we start
    // dispatching test cues — without this, only chains whose listener has already enabled
    // would see the cue.
    this.dispatcher.ensureHandlers()

    const fanout = this.ctx.getChainFanout()
    if (fanout.getChains().length === 0) {
      log.error('Cannot test effect: no active rig chains')
      return
    }

    const effectId = this.effectId
    if (!effectId) return
    const cue = getCueTypeFromId(effectId)
    if (cue === undefined) {
      log.error('Cannot test effect: no cue for ID', effectId)
      return
    }

    this.testCue = cue
    this.syncFrames()
  }

  /** Runs the frames while a test cue runs or a simulated player's star power is on. */
  private syncFrames(): void {
    const wanted = this.testCue !== null || this.starPower.some(Boolean)
    if (!wanted) {
      this.clearTestInterval()
    } else if (!this.testEffectInterval) {
      this.testEffectInterval = setInterval(() => this.sendFrame(), 16)
    }
  }

  private clearTestInterval(): void {
    if (this.testEffectInterval) {
      clearInterval(this.testEffectInterval)
      this.testEffectInterval = null
    }
  }

  private rb3LedPositions(): number[] {
    const mask = ledAggregateMask({ ledBanks: this.rb3LedState })
    const positions: number[] = []
    for (let i = 0; i < 8; i++) {
      if (mask & (1 << i)) positions.push(i)
    }
    return positions
  }

  /** Sends one frame: the test cue's dispatch, then the star power slot's. */
  private sendFrame(): void {
    const cue = this.testCue
    const cueId = cue === null ? 'None' : this.effectId ?? cue
    let strobe: StrobeState = 'Strobe_Off' as StrobeState
    if (cueId.indexOf('Strobe') > -1) {
      strobe = cueId as StrobeState
    }

    const data: CueData = {
      datagramVersion: 0,
      platform: 'Windows',
      currentScene: 'Gameplay',
      pauseState: 'Unpaused',
      venueSize: this.testVenueSize,
      beatsPerMinute: this.testBpm,
      songSection: 'Verse',
      guitarNotes: [],
      bassNotes: [],
      drumNotes: [],
      keysNotes: [],
      vocalNote: 0,
      harmony0Note: 0,
      harmony1Note: 0,
      harmony2Note: 0,
      lightingCue: cueId,
      postProcessing: this.ctx.getVenuePostProcessing?.() ?? 'Default',
      fogState: this.rb3LedState.fog,
      strobeState: strobe,
      performer: 0,
      trackMode: 'simulated',
      simulationCueGroup: this.testCueGroup,
      beat: 'Off',
      keyframe: 'Off',
      bonusEffect: false,
      ledBanks: {
        red: this.rb3LedState.red,
        green: this.rb3LedState.green,
        blue: this.rb3LedState.blue,
        yellow: this.rb3LedState.yellow,
      },
      ledColor: ledAggregateMask({ ledBanks: this.rb3LedState }) === 0 ? 'off' : this.rb3LastColour,
      ledPositions: this.rb3LedPositions(),
      ...starPowerFields(this.starPower),
    }

    try {
      // Dispatch through the injected domain dispatcher — `startInternal` guarantees this
      // domain's handlers exist on every chain, so this reaches every rig in lockstep.
      if (cue !== null) this.dispatcher.dispatch(cue, data)
      if (cue !== CueType.StarPower) this.dispatcher.dispatch(CueType.StarPower, data)
      sendToAllWindows(RENDERER_RECEIVE.CUE_HANDLED, data)
    } catch (error) {
      log.error('Error handling cue:', error)
    }
  }
}
