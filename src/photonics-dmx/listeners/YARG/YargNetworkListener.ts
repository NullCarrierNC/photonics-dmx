import dgram from 'dgram'
import { EventEmitter } from 'events'

import {
  CueData,
  CueType,
  isCueType,
  isKeyframeCueType,
  isNonDrivingCueType,
  startsLook,
  strobeCueTypeOf,
  InstrumentNoteType,
  DrumNoteType,
  type PostProcessing,
} from '../../cues/types/cueTypes'
import { createLogger } from '../../../shared/logger'
import type { CueRuntime } from '../../cueHandlers/CueRuntime'
import { monotonicNowMs } from '../../../shared/time'
import { MIN_SUPPORTED_DATAGRAM_VERSION, MAX_KNOWN_DATAGRAM_VERSION } from './yargTypes'
import { parseYargPacket } from './yargPacketParser'
import { PacketRejectMonitor } from '../packetRejectMonitor'
import {
  computeInstrumentRisingEdges,
  DuplicateDatagramFilter,
  shouldForwardFrame,
} from './yargFrameDispatch'
import { DEFAULT_STROBE_WATCHDOG_MS, StrobeWatchdog } from '../../processors/strobeWatchdog'
import { CueLifetime, type CueLifetimeSchedulePayload } from './cueLifetime'

const log = createLogger('YargNetworkListener')

const PORT = 36107

/** How often the fallback-cue condition is polled (ms). */
const FALLBACK_POLL_MS = 500

export class YargNetworkListener extends EventEmitter {
  private server: dgram.Socket | null = null
  private cueHandler: CueRuntime

  private listening = false

  /** Last forwarded frame (used for strobe edge detection and fallback context). */
  private lastData: CueData | null = null

  /** Last received frame before forward gating (may differ from lastData when throttled). */
  private lastReceivedData: CueData | null = null

  /** Timestamp (ms) when we last forwarded a frame to handlers. */
  private lastForwardedAt = 0

  /** Drops a datagram delivered twice, before it is parsed. */
  private readonly duplicateDatagrams = new DuplicateDatagramFilter()

  /** One-shot latch for the newer version warning, re-armed on start. */
  private newerVersionWarningEmitted = false

  /** Announces a run of rejected datagrams and the next accepted one, re-armed on start. */
  private readonly rejectMonitor = new PacketRejectMonitor({
    onUnrecognised: (datagramVersion) =>
      this.emit('packet-format-unrecognised', { datagramVersion }),
    onReadable: () => this.emit('packet-format-readable'),
  })

  /** Unknown lighting cue values already warned about this session, each warned about once. */
  private readonly unknownCuesWarned = new Set<string>()

  // Track the last scene to detect transitions
  private lastScene: 'Unknown' | 'Menu' | 'Gameplay' | 'Score' | 'Calibration' | 'Practice' | null =
    null

  /**
   * One datagram has crossed into or out of Gameplay, and the song starts or ends if the next one
   * is on the same side.
   */
  private sceneChangePending = false

  /** Bound while UDP bind() is pending; used to distinguish bind failures from runtime socket errors. */
  private startBindReject: ((reason: unknown) => void) | null = null

  // --- Fallback cue tracking ---
  /** Reads the configured Fallback Time (ms). 0 disables the feature. */
  private readonly getFallbackCueTimeMs: () => number
  /** Monotonic time the fallback window last restarted: every real cue, and the first blackout / no-cue of a run, reset it; a continuing run of blackouts does not, so a song that only streams blackouts falls through to the Fallback. */
  private lastCueReceivedAt = 0
  /** True when the previous lighting cue was non-driving (blackout / no-cue). The first such cue after a real cue still resets the window; only a continuing run of them is treated as non-driving. */
  private inNonDrivingRun = false
  /** True while the auto Fallback cue is the current look; any received cue clears it. */
  private fallbackActive = false
  /** Monotonic time the Fallback cue last fired; gates the re-fire window. */
  private lastFallbackFireAt = 0
  /** Polls for the fallback condition independently of incoming packets (covers YARG going silent). */
  private fallbackTimer: NodeJS.Timeout | null = null
  /**
   * Moves a lighting cue held past its lifetime to another group on the next beat, and the
   * Fallback on the next fallback poll.
   */
  private readonly cueLifetime: CueLifetime
  /**
   * Stops a strobe once YARG has been silent for the window, in every scene and setting, and
   * reports the silence. A silent YARG shows no venue, so the venue effect goes back to Default
   * until the next frame reports one, and star power stops until the next frame reports a player's.
   */
  private readonly strobeWatchdog = new StrobeWatchdog(
    DEFAULT_STROBE_WATCHDOG_MS,
    () => {
      log.info('YARG: strobe stopped after YARG went silent')
      this.cueHandler.stopActiveStrobe()
    },
    () => {
      this.cueHandler.stopStarPower()
      this.publishPostProcessing('Default')
      this.onQuiet()
    },
  )

  // --- Venue post-processing ---
  /** Receives the venue effect YARG is applying on screen, on change only. */
  private readonly onVenuePostProcessing: (state: PostProcessing) => void
  private readonly onFrame: (frame: CueData) => void
  private readonly onQuiet: () => void
  /** Last state handed to {@link onVenuePostProcessing}; null before the first packet of a session. */
  private lastPostProcessing: PostProcessing | null = null

  constructor(
    cueHandler: CueRuntime,
    options?: {
      getFallbackCueTimeMs?: () => number
      getCueMaxLifetimeMs?: () => number
      /** Receives the Max Cue Time countdown of the held lighting cue, on change only. */
      onCueLifetimeChange?: (payload: CueLifetimeSchedulePayload) => void
      onVenuePostProcessing?: (state: PostProcessing) => void
      /**
       * Each frame cue dispatch reads, once its scene is settled, for consumers outside it. The
       * Fallback cue stands in for the frame's own while the Fallback holds the look. A Fallback
       * that fires after YARG has gone quiet is not handed on.
       */
      onFrame?: (frame: CueData) => void
      /** YARG has sent nothing for the strobe watchdog's window. */
      onQuiet?: () => void
    },
  ) {
    super() // Initialize EventEmitter
    this.cueHandler = cueHandler
    this.getFallbackCueTimeMs = options?.getFallbackCueTimeMs ?? (() => 20000)
    this.cueLifetime = new CueLifetime(
      options?.getCueMaxLifetimeMs ?? (() => 0),
      options?.onCueLifetimeChange,
    )
    this.onVenuePostProcessing = options?.onVenuePostProcessing ?? ((): void => {})
    this.onFrame = options?.onFrame ?? ((): void => {})
    this.onQuiet = options?.onQuiet ?? ((): void => {})

    log.info('YargNetworkListener initialized.')
  }

  public start(): Promise<void> {
    if (this.listening) {
      log.warn('YargNetworkListener is already running.')
      return Promise.resolve()
    }

    if (this.startBindReject !== null) {
      log.warn('YargNetworkListener start already in progress.')
      return Promise.reject(new Error('YargNetworkListener start already in progress'))
    }

    if (!this.server) {
      this.server = dgram.createSocket({ type: 'udp4', recvBufferSize: 8192 })
      this.setupServerEvents(this.server)
    }

    const sock = this.server
    return new Promise<void>((resolve, reject) => {
      this.startBindReject = reject
      this.duplicateDatagrams.reset()
      this.newerVersionWarningEmitted = false
      this.rejectMonitor.reset()
      this.unknownCuesWarned.clear()
      this.resetSessionInputState()
      sock.bind(PORT, () => {
        // A stop while the bind was pending has already rejected this start and closed the socket.
        if (this.server !== sock) return
        this.startBindReject = null
        this.listening = true
        this.startFallbackPolling()
        this.strobeWatchdog.start()
        log.info(`YargNetworkListener started and listening on port ${PORT}`)
        resolve()
      })
    })
  }

  /**
   * Closes the UDP socket and resolves when the OS has released the port
   * (required before a new listener can bind the same port). Only the call that takes the socket
   * out of `server` closes it.
   */
  public stop(): Promise<void> {
    const sock = this.server
    this.server = null
    this.listening = false
    if (this.startBindReject) {
      this.startBindReject(new Error('YargNetworkListener stopped before it started listening'))
      this.startBindReject = null
    }
    this.stopFallbackPolling()
    this.strobeWatchdog.stop()
    this.cueLifetime.reset()
    this.publishPostProcessing('Default')
    if (!sock) {
      return Promise.resolve()
    }
    return new Promise((resolve) => {
      sock.close(() => {
        log.info('YargNetworkListener server closed.')
        resolve()
      })
    })
  }

  public shutdown(): Promise<void> {
    return this.stop()
  }

  /** The Max Cue Time countdown last handed to `onCueLifetimeChange`. */
  public getCueLifetimeSchedule(): CueLifetimeSchedulePayload {
    return this.cueLifetime.lastSchedule()
  }

  /** Begin polling for the fallback condition. Idempotent. */
  private startFallbackPolling(): void {
    if (this.fallbackTimer) {
      return
    }
    this.fallbackTimer = setInterval(() => this.checkFallback(), FALLBACK_POLL_MS)
  }

  /** Stop polling and reset the fallback state. */
  private stopFallbackPolling(): void {
    if (this.fallbackTimer) {
      clearInterval(this.fallbackTimer)
      this.fallbackTimer = null
    }
    this.fallbackActive = false
    this.inNonDrivingRun = false
  }

  /**
   * Fire the auto Fallback cue when a song is playing and no *driving* YARG lighting cue has been
   * received within the configured window, i.e. YARG has gone silent, or is only streaming a
   * continuing run of blackout / no-cue cues (the first blackout of a run still counts as driving;
   * see isNonDrivingCueType). Re-fires every window, and each re-fire keeps the implementation the
   * Fallback already has. Max Cue Time is timed from when the Fallback's current pick began, and
   * once it has run the poll expires that pick and fires again, so the registry may pick another
   * library's Fallback. The poll stands in for the beat, since the Fallback runs on wall-clock
   * time. Runs independently of incoming packets so it still triggers when YARG stops sending
   * entirely. Only fires during Gameplay and never while paused; a Fallback Time of 0 disables it.
   */
  private checkFallback(): void {
    const fallbackMs = this.getFallbackCueTimeMs()
    if (fallbackMs <= 0) {
      return
    }
    if (this.lastScene !== 'Gameplay') {
      return
    }
    const data = this.lastData
    if (!data || data.pauseState === 'Paused') {
      return
    }
    const now = monotonicNowMs()
    if (this.fallbackActive) {
      if (this.cueLifetime.expires(CueType.Fallback, true, now)) {
        this.cueHandler.expireCueSelection(CueType.Fallback)
      } else if (now - this.lastFallbackFireAt < fallbackMs) {
        return
      }
    } else {
      if (now - this.lastCueReceivedAt < fallbackMs) {
        return
      }
      this.fallbackActive = true
      // The Fallback's first pick starts its lifetime.
      this.cueLifetime.expires(CueType.Fallback, true, now)
    }
    this.lastFallbackFireAt = now
    log.info('YARG: Fallback cue triggered (no new lighting cue within fallback window)')
    this.cueHandler.stopActiveStrobe()
    this.cueHandler.stopStarPower()
    const fallback: CueData = { ...data, lightingCue: CueType.Fallback, trackMode: 'tracked' }
    void this.cueHandler.handleCue(CueType.Fallback, fallback)
    // A silent YARG leaves lastData holding fog and bonus states no game reports any more.
    if (!this.strobeWatchdog.hasLapsed()) this.onFrame(fallback)
  }

  /**
   * Runtime events for one socket. Each handler acts only while that socket is the live one. A
   * runtime error stops the listener before it is reported, so a subscriber cannot keep it open.
   */
  private setupServerEvents(sock: dgram.Socket) {
    sock.on('error', (err) => {
      if (this.server !== sock) return
      const bindReject = this.startBindReject
      if (bindReject !== null) {
        this.startBindReject = null
        log.error(`Server error during bind:\n${err.stack}`)
        void this.stop().finally(() => {
          bindReject(err)
        })
        return
      }

      log.error(`Server error:\n${err.stack}`)
      const message = err instanceof Error ? err.message : String(err)
      void this.stop()
      this.emit('yarg-error', {
        type: 'runtime-error',
        message,
      })
    })

    sock.on('listening', () => {
      if (this.server !== sock) return
      const address = sock.address()
      log.info(`Listening for YARG events on ${address.address}:${address.port}`)
    })

    sock.on('message', (msg) => {
      try {
        this.deserializePacket(msg)
      } catch (error) {
        log.error('Failed to parse message:', error)
      }
    })
  }

  /** Minimum supported datagram version for full cue payloads (excluding shutdown sentinel 0). */
  protected getMinSupportedDatagramVersion(): number {
    return MIN_SUPPORTED_DATAGRAM_VERSION
  }

  /** Reset dispatch and handler edge baselines at YARG session boundaries. */
  private resetSessionInputState(): void {
    this.cueHandler.resetSessionState()
    this.strobeWatchdog.setStrobeRunning(false)
    this.cueLifetime.reset()
    this.lastData = null
    this.lastReceivedData = null
    this.lastForwardedAt = 0
    this.lastScene = null
    this.sceneChangePending = false
    this.publishPostProcessing('Default')
  }

  /** Forward a venue post-processing change once. */
  private publishPostProcessing(state: PostProcessing): void {
    if (state === this.lastPostProcessing) {
      return
    }
    this.lastPostProcessing = state
    this.onVenuePostProcessing(state)
  }

  private emitNewerVersionWarning(datagramVersion: number): void {
    if (this.newerVersionWarningEmitted) {
      return
    }
    this.newerVersionWarningEmitted = true
    this.emit('yarg-error', {
      type: 'datagram-version-newer',
      severity: 'warning' as const,
      message: `YARG datagram version ${datagramVersion} is newer than this build supports (${MAX_KNOWN_DATAGRAM_VERSION}). Lighting may not work correctly. Check for a Photonics update.`,
      datagramVersion,
    })
  }

  private deserializePacket(buffer: Buffer) {
    try {
      if (this.duplicateDatagrams.isDuplicate(buffer, monotonicNowMs())) {
        return
      }
      const result = parseYargPacket(buffer, this.getMinSupportedDatagramVersion())
      if (result.kind === 'reject') {
        this.rejectMonitor.rejected(result.datagramVersion)
      } else if (result.kind === 'cue' && result.newerVersionWarning) {
        // A newer version is read only in part, so it counts as a datagram this build cannot read.
        this.rejectMonitor.rejected(result.data.datagramVersion)
      } else {
        this.rejectMonitor.accepted()
      }

      switch (result.kind) {
        case 'shutdown': {
          log.info('YARG shutdown notification (datagram version 0)')
          const last = this.lastData
          // A quit mid-song ends the song, releasing its once-per-song group and motion locks.
          if (this.lastScene === 'Gameplay') {
            this.cueHandler.notifySongEnd()
          }
          this.resetSessionInputState()
          // The game has gone, so nothing will replace the running look or reach the Fallback.
          // Fade it out as a chart blackout would.
          if (last) {
            void this.cueHandler.handleCue(CueType.Blackout_Slow, {
              ...last,
              lightingCue: CueType.Blackout_Slow,
            })
          }
          this.emit('yarg-error', {
            type: 'yarg-shutdown',
            message: 'YARG Has Shutdown',
            datagramVersion: 0,
          })
          return
        }
        case 'reject':
          // Once a session per reason: a game on the wrong format rejects every packet.
          if (!this.rejectMonitor.firstOfReason(result.reason)) return
          if (result.reason === 'version-too-old') log.error(result.detail)
          else log.warn(`Invalid YARG packet: ${result.detail}`)
          return
        case 'cue':
          if (result.newerVersionWarning) {
            this.emitNewerVersionWarning(result.data.datagramVersion)
          }
          this.processCueData(result.data)
          return
      }
    } catch (error) {
      log.error('YARG Listener: Error during packet deserialization:', error)
    }
  }

  /**
   * Process one frame of cue data: lighting cue, strobe (including passive strobe-off), beat or
   * measure, keyframe, instrument notes and the vocal note edge. Used by deserializePacket and by
   * tests for passive strobe behaviour.
   * Forwards on pulse packets, instrument/vocal/level changes, or a 30 Hz keepalive.
   */
  public processCueData(YargCueData: CueData): void {
    const now = monotonicNowMs()
    this.strobeWatchdog.packetSeen()
    const forward = shouldForwardFrame(
      this.lastReceivedData,
      YargCueData,
      this.lastForwardedAt,
      now,
    )
    this.lastReceivedData = YargCueData

    // A pending scene change is settled by the very next datagram, so that one is forwarded.
    if (!forward && !this.sceneChangePending) {
      return
    }

    const scene = this.handleSceneTransition(YargCueData.currentScene)
    if (scene === null) {
      return
    }

    // Read off the raw frame rather than the cue dispatch below, which is skipped for unknown cue
    // strings and while the fallback cue holds the look. Outside a venue the effect does not
    // apply, so a byte left over from the last song cannot colour the menu.
    const showsVenue = scene === 'Gameplay' || scene === 'Practice'
    this.publishPostProcessing(showsVenue ? YargCueData.postProcessing : 'Default')

    const cueType = YargCueData.lightingCue
    if (cueType && isCueType(cueType)) {
      // During gameplay a menu-side cue describes a screen the player has left, so it is
      // dropped and the song-start blackout holds. Practice keeps it, having had no blackout
      // of its own. Strobes ride the strobe byte, whose edges and silence watchdog stop them,
      // so a strobe value is dropped the same way. A dropped cue touches no fallback state, so
      // the window keeps running for a chart that never sends one.
      if (startsLook(cueType, scene === 'Gameplay')) {
        // Fallback window: real cues and the first blackout/no-cue of a run reset the window.
        // A continuing run of non-driving cues does not, so songs that only stream blackouts
        // fall through to the Fallback poller.
        const nonDriving = isNonDrivingCueType(cueType)
        const continuingBlackoutRun = nonDriving && this.inNonDrivingRun
        if (continuingBlackoutRun) {
          // Non-driving run: don't reset the window; suppress while Fallback owns the look.
          if (!this.fallbackActive) {
            void this.cueHandler.handleCue(cueType, YargCueData)
          }
        } else {
          // Driving cue (or first blackout of a run): reset the window and clear active Fallback.
          this.lastCueReceivedAt = monotonicNowMs()
          this.fallbackActive = false
          const onBeat = YargCueData.beat === 'Strong' || YargCueData.beat === 'Measure'
          if (nonDriving) {
            this.cueLifetime.reset()
          } else if (this.cueLifetime.expires(cueType, onBeat, this.lastCueReceivedAt)) {
            this.cueHandler.expireCueSelection(cueType)
          }
          void this.cueHandler.handleCue(cueType, YargCueData)
        }
        this.inNonDrivingRun = nonDriving
      } else if (isKeyframeCueType(cueType)) {
        // A keyframe steps the running cue on and leaves the window and the lifetime to the
        // cue it steps.
        void this.cueHandler.handleCue(cueType, YargCueData)
      }
    } else if (!this.unknownCuesWarned.has(YargCueData.lightingCue)) {
      this.unknownCuesWarned.add(YargCueData.lightingCue)
      log.warn(`Unknown lighting cue value received: ${YargCueData.lightingCue}`)
    }
    // After the lighting cue, which settles whether the Fallback holds the look.
    const lookFrame = this.fallbackActive
      ? { ...YargCueData, lightingCue: CueType.Fallback }
      : YargCueData
    this.onFrame(lookFrame)

    const strobeCue = strobeCueTypeOf(YargCueData.strobeState)
    const previousHadActiveStrobe =
      this.lastData !== null && strobeCueTypeOf(this.lastData.strobeState) !== CueType.Strobe_Off
    const currentHasActiveStrobe = strobeCue !== CueType.Strobe_Off

    // While the Fallback plays, the chart is in a run of blackouts that holds any strobe back, and
    // the strobe stays held until a driving cue ends the Fallback.
    const strobeDispatched = currentHasActiveStrobe && !this.fallbackActive
    if (strobeDispatched) {
      void this.cueHandler.handleCue(strobeCue, YargCueData)
    } else if (previousHadActiveStrobe && !currentHasActiveStrobe) {
      void this.cueHandler.handleCue(CueType.Strobe_Off, YargCueData)
    }
    this.strobeWatchdog.setStrobeRunning(strobeDispatched)

    // The star power slot gets every frame as the look reads it, and decides from that and its own
    // state whether star power runs.
    void this.cueHandler.handleCue(CueType.StarPower, lookFrame)

    // After the cues, so a transition they submit to wait for this frame's beat, measure or
    // keyframe starts on it.
    switch (YargCueData.beat) {
      case 'Strong':
        this.cueHandler.handleBeat()
        break
      case 'Measure':
        this.cueHandler.handleMeasure()
        break
    }

    switch (YargCueData.keyframe) {
      case 'First':
        this.cueHandler.handleKeyframeFirst()
        break
      case 'Next':
        this.cueHandler.handleKeyframeNext()
        break
      case 'Previous':
        this.cueHandler.handleKeyframePrevious()
        break
    }

    const noteEdges = computeInstrumentRisingEdges(this.lastData, YargCueData)
    for (const note of noteEdges.drumNotes) {
      if (note !== DrumNoteType.None) {
        this.cueHandler.handleDrumNote(note, YargCueData)
      }
    }
    for (const note of noteEdges.guitarNotes) {
      if (note !== InstrumentNoteType.None) {
        this.cueHandler.handleGuitarNote(note, YargCueData)
      }
    }
    for (const note of noteEdges.bassNotes) {
      if (note !== InstrumentNoteType.None) {
        this.cueHandler.handleBassNote(note, YargCueData)
      }
    }
    for (const note of noteEdges.keysNotes) {
      if (note !== InstrumentNoteType.None) {
        this.cueHandler.handleKeysNote(note, YargCueData)
      }
    }

    this.cueHandler.handleVocalNote(YargCueData)

    this.lastData = YargCueData
    this.lastForwardedAt = now
  }

  /**
   * Handle scene transitions. Gameplay seen on the first frame of a session (a controller restart
   * or a listener enabled mid-song), or reached from any other scene once two datagrams in a row
   * are in it, starts a song: the rig blacks out to clear whatever the previous screen lit, and the
   * song's group selection begins. Leaving Gameplay ends the song once two datagrams in a row are
   * off it. One datagram alone can be a late or stray one, so it belongs to neither scene and
   * dispatches nothing, and the next datagram settles the change and dispatches as the new scene.
   * @param currentScene The current scene from the YARG packet
   * @returns The scene the listener is in after this frame, or null while a change is pending
   */
  private handleSceneTransition(
    currentScene: 'Unknown' | 'Menu' | 'Gameplay' | 'Score' | 'Calibration' | 'Practice',
  ): CueData['currentScene'] | null {
    const lastScene = this.lastScene
    const crossesGameplay =
      lastScene !== null && (lastScene === 'Gameplay') !== (currentScene === 'Gameplay')
    if (crossesGameplay && !this.sceneChangePending) {
      this.sceneChangePending = true
      return null
    }
    this.sceneChangePending = false

    if (this.lastScene !== null && this.lastScene !== currentScene) {
      log.info(`YARG: Scene transition detected: ${this.lastScene} -> ${currentScene}`)
    }

    if (currentScene === 'Gameplay' && this.lastScene !== 'Gameplay') {
      log.info('YARG: Song starting - triggering blackout to clear the previous lighting')
      // The fallback window and the cue lifetime both start fresh from song start.
      this.lastCueReceivedAt = monotonicNowMs()
      this.fallbackActive = false
      this.inNonDrivingRun = false
      this.cueLifetime.reset()
      // Trigger a fast blackout to clear the previous lighting. The song-start notice follows it
      // because it ends the chart-blackout hold that blackout arms, so a strobe the chart opens
      // with plays.
      void this.cueHandler.handleCue(CueType.Blackout_Fast, {
        datagramVersion: 0,
        platform: 'Unknown',
        currentScene: currentScene,
        pauseState: 'Unpaused',
        venueSize: 'NoVenue',
        beatsPerMinute: 0,
        songSection: 'None',
        guitarNotes: [],
        bassNotes: [],
        drumNotes: [],
        keysNotes: [],
        vocalNote: 0,
        harmony0Note: 0,
        harmony1Note: 0,
        harmony2Note: 0,
        lightingCue: 'Blackout_Fast',
        postProcessing: 'Default',
        fogState: false,
        strobeState: 'Strobe_Off',
        performer: 0,
        trackMode: 'tracked',
        beat: 'Off',
        keyframe: 'Off',
        bonusEffect: false,
      })
      this.cueHandler.notifySongStart()
    }

    if (this.lastScene === 'Gameplay' && currentScene !== 'Gameplay') {
      this.fallbackActive = false
      this.cueHandler.notifySongEnd()
    }

    // Update the last scene
    this.lastScene = currentScene
    return currentScene
  }
}
