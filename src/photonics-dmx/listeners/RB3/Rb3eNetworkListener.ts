import * as dgram from 'dgram'
import { EventEmitter } from 'events'
import { isRb3MenuScreen, Rb3ePacketType, Rb3GameState, type Rb3GameStateEvent } from './rb3eTypes'
import { CueData, StrobeState } from '../../cues/types/cueTypes'
import { createLogger } from '../../../shared/logger'
import {
  createRb3eCueData,
  decodeBandInfo,
  decodeScore,
  describeRejectReason,
  parseRb3ePacketHeader,
  parseStageKitData,
  readNullTerminatedString,
} from './rb3ePacketParser'
import type { StageKitPersistentState } from './rb3ePacketParser'
import { PacketRejectMonitor } from '../packetRejectMonitor'

const log = createLogger('Rb3eNetworkListener')

// Use the same port that RB3Enhanced sends to.
const PORT = 21070

/**
 * Listens for RB3Enhanced's UDP datagrams and decodes them. Every datagram it reads is announced as
 * `rb3e:packet`, StageKit packets are emitted as `stagekit:data`, the fog each StageKit packet or
 * menu leaves as `rb3e:fog`, game state and screen changes as `rb3e:gameState` and
 * `rb3e:screenName`, and a run of datagrams this build cannot read as `packet-format-unrecognised`.
 */
export class Rb3eNetworkListener extends EventEmitter {
  private server: dgram.Socket | null = null
  private listening = false
  // Track persistent strobe state across all packet types
  private _currentStrobeState: StrobeState = 'Strobe_Off'
  // Track persistent fog state (StageKit FogOn/FogOff commands) across all packet types
  private _currentFogState: boolean = false
  // Packet counter for debugging
  private packetCount = 0
  private runtimeErrorEmitted = false
  /** Announces a run of rejected datagrams and the next accepted one, re-armed on start. */
  private readonly rejectMonitor = new PacketRejectMonitor({
    onUnrecognised: () => this.emit('packet-format-unrecognised', {}),
    onReadable: () => this.emit('packet-format-readable'),
  })
  /** Rejects the start whose bind is pending. Null when no bind is in flight. */
  private startBindReject: ((reason: Error) => void) | null = null

  constructor() {
    super()
    log.info('Rb3eNetworkListener initialized as event emitter.')
  }

  /** Binds the UDP socket. Rejects on bind failure. Post-bind errors use `setupServerEvents`. */
  public start(): Promise<void> {
    if (this.listening) {
      log.warn('RB3ENetworkListener is already running.')
      return Promise.resolve()
    }
    if (this.startBindReject !== null) {
      log.warn('RB3ENetworkListener start already in progress.')
      return Promise.reject(new Error('RB3ENetworkListener start already in progress'))
    }
    log.info(`RB3ENetworkListener: Starting UDP server on port ${PORT}...`)
    this.runtimeErrorEmitted = false
    this.rejectMonitor.reset()
    const sock = dgram.createSocket('udp4')
    this.server = sock
    this.setupServerEvents(sock)
    return new Promise((resolve, reject) => {
      const onListening = (): void => {
        sock.off('error', onBindError)
        this.startBindReject = null
        this.listening = true
        log.info(`RB3ENetworkListener started and listening on port ${PORT}`)
        resolve()
      }
      const onBindError = (err: Error): void => {
        sock.off('listening', onListening)
        this.startBindReject = null
        this.server = null
        this.listening = false
        sock.close(() => reject(err))
      }
      // A stop during the bind closes the socket, which never reports listening or an error.
      this.startBindReject = (reason) => {
        sock.off('listening', onListening)
        sock.off('error', onBindError)
        reject(reason)
      }
      sock.once('listening', onListening)
      sock.once('error', onBindError)
      sock.bind(PORT)
    })
  }

  /** Closes the UDP socket once the OS has released the port. */
  public stop(): Promise<void> {
    const bindReject = this.startBindReject
    this.startBindReject = null
    bindReject?.(new Error('RB3ENetworkListener stopped before it started listening'))
    if (!this.server) {
      this.listening = false
      return Promise.resolve()
    }
    return new Promise((resolve) => {
      const sock = this.server!
      this.server = null
      this.listening = false
      sock.close(() => {
        log.info('RB3ENetworkListener server closed.')
        resolve()
      })
    })
  }

  public shutdown(): Promise<void> {
    return this.stop()
  }

  /**
   * Runtime events for one socket. Each handler acts only while that socket is the live one. A
   * socket is closed by whichever of stop() and the error handler takes it out of `server`.
   */
  private setupServerEvents(sock: dgram.Socket) {
    sock.on('error', (err) => {
      // Bind failures use start()'s one-shot handler.
      if (!this.listening || this.server !== sock) return
      log.error(`Server error:\n${err.stack}`)
      this.server = null
      this.listening = false
      sock.close()
      const message = err instanceof Error ? err.message : String(err)
      if (!this.runtimeErrorEmitted) {
        this.runtimeErrorEmitted = true
        this.emit('rb3-error', {
          type: 'runtime-error',
          message,
        })
      }
    })

    sock.on('listening', () => {
      if (this.server !== sock) return
      const address = sock.address()
      log.info(`Listening for RB3E events on ${address.address}:${address.port}`)
    })

    sock.on('message', (msg) => {
      try {
        this.deserializePacket(msg)
      } catch (error) {
        log.error('Failed to parse message:', error)
      }
    })
  }

  private deserializePacket(buffer: Buffer) {
    try {
      const parsed = parseRb3ePacketHeader(buffer, Date.now())
      if (!parsed.ok) {
        if (this.rejectMonitor.firstOfReason(parsed.reason.kind)) {
          log.warn(describeRejectReason(parsed.reason))
        }
        // RB3E adds event types a build can safely skip, so an unknown one is not counted.
        if (parsed.reason.kind !== 'bad-type') this.rejectMonitor.rejected()
        return
      }
      this.rejectMonitor.accepted()
      // Any datagram, score and band info among them, shows the game is still there.
      this.emit('rb3e:packet')

      const { header, payload } = parsed
      const packetType = header.type
      this.packetCount++

      const cueData = createRb3eCueData(this.stageKitState(), header.platform)

      switch (packetType) {
        case Rb3ePacketType.EVENT_ALIVE:
          this.handleAlive(payload, cueData)
          break

        case Rb3ePacketType.EVENT_STATE:
          this.handleGameState(payload, cueData)
          break

        case Rb3ePacketType.EVENT_SONG_NAME:
          this.handleSongName(payload, cueData)
          break

        case Rb3ePacketType.EVENT_SONG_ARTIST:
          this.handleSongArtist(payload, cueData)
          break

        case Rb3ePacketType.EVENT_SONG_SHORTNAME:
          this.handleSongShortName(payload, cueData)
          break

        case Rb3ePacketType.EVENT_SCORE:
          this.handleScore(payload, cueData)
          break

        case Rb3ePacketType.EVENT_STAGEKIT:
          this.handleStageKit(payload, cueData)
          break

        case Rb3ePacketType.EVENT_BAND_INFO:
          this.handleBandInfo(payload, cueData)
          break

        case Rb3ePacketType.EVENT_VENUE_NAME:
          this.handleVenueName(payload, cueData)
          break

        case Rb3ePacketType.EVENT_SCREEN_NAME:
          this.handleScreenName(payload, cueData)
          break

        case Rb3ePacketType.EVENT_DX_DATA:
          this.handleDxData(payload, cueData)
          break

        default:
          log.warn(`Unknown RB3E packet type: ${packetType}`)
          return
      }
    } catch (error) {
      log.error('Error processing RB3E packet:', error)
      log.error('Packet buffer:', buffer.toString('hex'))
    }
  }

  public destroy(): Promise<void> {
    return this.stop()
  }

  // Helper Methods for non‐lighting RB3E events
  private handleAlive(payload: Buffer, cueData: CueData) {
    const txt = readNullTerminatedString(payload)
    cueData.rb3BuildTag = txt
    log.info(`RB3E_EVENT_ALIVE => ${txt}`)
  }

  // A menu, entered by game state or by screen name, ends the song, so its strobe and fog do not
  // carry into the next one.
  private endSongStageKitState(cueData: CueData): void {
    this._currentStrobeState = 'Strobe_Off'
    this.holdFog(false)
    cueData.strobeState = 'Strobe_Off'
    cueData.fogState = false
  }

  private handleGameState(payload: Buffer, cueData: CueData) {
    // Single byte: 0 = menus, 1 = in‐game
    if (payload.length < 1) return
    const stateByte = payload.readUInt8(0)
    const gameState: Rb3GameState = stateByte === 0 ? 'Menus' : 'InGame'

    log.info(`RB3E_EVENT_STATE => ${gameState}`)

    if (gameState === 'Menus') this.endSongStageKitState(cueData)

    const event: Rb3GameStateEvent = {
      gameState,
      platform: cueData.rb3Platform || 'Unknown',
      timestamp: Date.now(),
      cueData,
    }
    this.emit('rb3e:gameState', event)
  }

  private handleSongName(payload: Buffer, cueData: CueData) {
    const name = readNullTerminatedString(payload)
    cueData.rb3SongName = name

    log.info(`RB3E_EVENT_SONG_NAME => ${name}`)
  }

  private handleSongArtist(payload: Buffer, cueData: CueData) {
    const artist = readNullTerminatedString(payload)
    cueData.rb3SongArtist = artist

    log.info(`RB3E_EVENT_SONG_ARTIST => ${artist}`)
  }

  private handleSongShortName(payload: Buffer, cueData: CueData) {
    const shortName = readNullTerminatedString(payload)
    cueData.rb3SongShortName = shortName

    log.info(`RB3E_EVENT_SONG_SHORTNAME => ${shortName}`)
  }

  private handleScore(payload: Buffer, _cueData: CueData) {
    const score = decodeScore(payload)
    if (!score) {
      log.warn(`Score payload too short, expected >=21, got ${payload.length}`)
      return
    }
    const { totalScore, memberScores, stars } = score

    _cueData.totalScore = totalScore
    _cueData.memberScores = memberScores
    _cueData.stars = stars

    log.info(
      `RB3E_EVENT_SCORE => totalScore=${totalScore}, stars=${stars}, memberScores=${memberScores}`,
    )
  }

  private handleStageKit(payload: Buffer, cueData: CueData) {
    // StageKit struct has 2 bytes: LeftChannel, RightChannel
    if (payload.length < 2) {
      log.warn(`STAGEKIT payload too short: expected 2 bytes, got ${payload.length}`)
      return
    }

    const { data, state } = parseStageKitData(
      payload.readUInt8(0),
      payload.readUInt8(1),
      this.stageKitState(),
      Date.now(),
    )
    this._currentStrobeState = state.strobeState
    this.holdFog(state.fogState)

    // The packet may have carried a strobe or fog command, so the frame reports the state it left.
    cueData.strobeState = state.strobeState
    cueData.fogState = state.fogState

    this.emit('stagekit:data', data)
  }

  /** Holds the fog state and announces it as `rb3e:fog`. */
  private holdFog(fog: boolean): void {
    this._currentFogState = fog
    this.emit('rb3e:fog', fog)
  }

  /** Strobe and fog as the last StageKit packet left them. */
  private stageKitState(): StageKitPersistentState {
    return {
      strobeState: this._currentStrobeState,
      fogState: this._currentFogState,
    }
  }

  private handleBandInfo(payload: Buffer, cueData: CueData) {
    const members = decodeBandInfo(payload)
    if (!members) {
      log.warn(`Band info payload too short: expected >=12, got ${payload.length}`)
      return
    }

    cueData.rb3BandInfo = { members }

    log.info(`RB3E_EVENT_BAND_INFO => members: ${JSON.stringify(members)}`)
  }

  private handleVenueName(payload: Buffer, cueData: CueData) {
    const venue = readNullTerminatedString(payload)
    cueData.rb3VenueName = venue

    log.info(`RB3E_EVENT_VENUE_NAME => ${venue}`)
  }

  private handleScreenName(payload: Buffer, cueData: CueData) {
    const screen = readNullTerminatedString(payload)
    cueData.rb3ScreenName = screen
    if (isRb3MenuScreen(screen)) this.endSongStageKitState(cueData)

    // Emit screen name event for event processors to handle
    this.emit('rb3e:screenName', {
      screenName: screen,
      timestamp: Date.now(),
    })

    log.info(`RB3E_EVENT_SCREEN_NAME => ${screen}`)
  }

  private handleDxData(payload: Buffer, cueData: CueData) {
    // Typically 10 bytes identifyValue + up to 240 for string
    if (payload.length < 10) {
      log.warn(`DX data payload too short: expected >=10, got ${payload.length}`)
      return
    }

    const identifyValue = readNullTerminatedString(payload.subarray(0, 10))
    const string = readNullTerminatedString(payload.subarray(10))

    cueData.rb3ModData = {
      identifyValue,
      string,
    }

    log.info(`RB3E_EVENT_DX_DATA => identifyValue: ${identifyValue}, string: ${string}`)
  }
}
