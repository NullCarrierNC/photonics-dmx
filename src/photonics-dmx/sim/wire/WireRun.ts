import { EventEmitter } from 'events'
import { ChainFanout } from '../../controllers/ChainFanout'
import { RigChain } from '../../controllers/RigChain'
import { DmxPublisher } from '../../controllers/DmxPublisher'
import { OutputFaultHold } from '../../controllers/OutputFaultHold'
import { MasterOutputState, type MasterOutputSnapshot } from '../../controllers/MasterOutputState'
import type { PublisherSenders } from '../../controllers/SenderManager'
import type { FixtureTemplateLookup } from '../../controllers/fixtureChannelWriter'
import { CueHandler } from '../../cueHandlers/CueHandler'
import { AudioCueHandler } from '../../cueHandlers/AudioCueHandler'
import { createAudioMotionCoordinator } from '../../cueHandlers/audioMotionCoordinator'
import { AudioCueRegistry } from '../../cues/registries/AudioCueRegistry'
import { AudioCueProcessor } from '../../processors/AudioCueProcessor'
import { DEFAULT_AUDIO_CONFIG } from '../../listeners/Audio/AudioConfig'
import { noopRuntimeBroadcaster } from '../../runtime/broadcaster'
import { AudioFrameDriver, audioAnalysisFrame, type AudioFrameState } from '../AudioFrameDriver'
import { getCueRegistry } from '../../cues/registries/cueRegistries'
import { YargNetworkListener } from '../../listeners/YARG/YargNetworkListener'
import {
  parseStageKitData,
  type StageKitPersistentState,
} from '../../listeners/RB3/rb3ePacketParser'
import { Rb3StageKitCueProcessor } from '../../processors/Rb3StageKitCueProcessor'
import { Rb3StageKitDirectProcessor } from '../../processors/Rb3StageKitDirectProcessor'
import type { DmxRig, WireSenderId } from '../../types'
import { hzToThrottleIntervalMs } from '../../../shared/dmxOutputRefresh'
import type { WireClock } from './RealTimeClock'
import { MANUAL_MOTION_TIMING, holdToLibrary, setManualMotion } from '../manualMotion'

/** One buffer as it left the publisher for a wire sender, stamped with the virtual clock. */
export interface WireSend {
  ms: number
  wireId: WireSenderId
  buffer: Readonly<Record<number, number>>
}

export interface WireRunOptions {
  /** The active rigs, each routed by its `outputs`. Cue input drives the first. */
  rigs: DmxRig[]
  /** The wire senders switched on. The default is sACN alone. */
  senders?: WireSenderId[]
  clock: WireClock
  /** Receives every buffer the publisher sends to a wire sender. */
  onSend: (send: WireSend) => void
  /** Also hands each buffer to a real sender, whose result the publisher sees. */
  forward?: (wireId: WireSenderId, buffer: Record<number, number>) => Promise<boolean>
  /** The publisher's output rate. The app's default is 44 Hz. */
  outputRateHz?: number
  /**
   * A wire sender's own output rate, which holds back what the publisher sends it as the network
   * senders do. A sender with none takes every buffer.
   */
  senderRatesHz?: Partial<Record<WireSenderId, number>>
  /** How long the publisher holds wire output. The default is 0. */
  lagCompensationMs?: number
  /** The YARG lighting library the registry is limited to. */
  yargLibrary?: string
  /** The audio library the audio registry is limited to. */
  audioLibrary?: string
  /**
   * Audio frames go through the audio processor with audio strobes on, whose energy trigger rolls
   * the strobe from each frame's level. The frames' own strobe is unused.
   */
  audioTrigger?: boolean
  /** The RB3 library the RB3 registry is limited to. */
  rb3Library?: string
  /**
   * RB3 cue mode (the default), or direct mode, where StageKit LEDs map straight onto the lights
   * with no lighting or motion cues.
   */
  rb3Mode?: 'cue' | 'direct'
  /** A manual motion cue from the input's own motion library, or none to leave motion off. */
  motion?: { groupId: string; cueId: string } | null
  /** The master output controls, when they outlive the run. A run has its own otherwise. */
  masterOutput?: MasterOutputState
  /** The fixture template each rig light names, as the app's publisher reads it. */
  getFixtureTemplate?: FixtureTemplateLookup
}

/**
 * A wire sender's send rate, held as the network senders hold theirs: a buffer inside the interval
 * since the last send waits, a newer one replaces it, and the one waiting goes out when the
 * interval ends.
 */
class SenderThrottle {
  private lastSentMs: number | null = null
  private held: Record<number, number> | null = null
  private heldCallers: Array<(delivered: boolean) => void> = []
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly intervalMs: number,
    private readonly now: () => number,
    private readonly sendNow: (buffer: Record<number, number>) => Promise<boolean>,
  ) {}

  public send(buffer: Record<number, number>): Promise<boolean> {
    const now = this.now()
    const sinceLast = this.lastSentMs === null ? Infinity : now - this.lastSentMs
    if (sinceLast < this.intervalMs) {
      this.held = { ...buffer }
      this.timer ??= setTimeout(() => this.flush(), this.intervalMs - sinceLast)
      return new Promise((resolve) => this.heldCallers.push(resolve))
    }
    this.lastSentMs = now
    this.held = null
    this.answerHeld(true)
    return this.sendNow(buffer)
  }

  /** Sends this buffer now and drops the one waiting, as a network sender's sendAtOnce does. */
  public sendAtOnce(buffer: Record<number, number>): Promise<boolean> {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.lastSentMs = null
    this.held = null
    this.answerHeld(true)
    return this.send(buffer)
  }

  /**
   * Sends the buffer waiting at once and holds nothing more, as a network sender's stop puts its
   * blackout on the wire.
   */
  public stop(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    const buffer = this.held
    this.held = null
    if (!buffer) return
    const callers = this.heldCallers
    this.heldCallers = []
    void this.sendNow(buffer).then((delivered) => callers.forEach((answer) => answer(delivered)))
  }

  private flush(): void {
    this.timer = null
    const buffer = this.held
    if (!buffer) return
    const callers = this.heldCallers
    this.heldCallers = []
    void this.send(buffer).then((delivered) => callers.forEach((answer) => answer(delivered)))
  }

  private answerHeld(delivered: boolean): void {
    const callers = this.heldCallers
    this.heldCallers = []
    callers.forEach((answer) => answer(delivered))
  }
}

/**
 * One rig as ControllerGraph builds it: a RigChain on the virtual clock in a ChainFanout, cue
 * handlers bound to it, and a DmxPublisher subscribed to the chain whose wire senders hand every
 * buffer to `onSend`. The publisher and every handler share the fanout's strobe state, as in the
 * app. YARG frames go through the real YargNetworkListener, as live YARG input does. Further rigs
 * reach the publisher for routing and the DMX Console, with no chain of their own.
 */
export class WireRun {
  private readonly chain: RigChain
  private readonly fanout: ChainFanout
  private readonly publisher: DmxPublisher
  private readonly masterOutput: MasterOutputState
  private yargHandler: CueHandler | null = null
  private audioHandler: AudioCueHandler | null = null
  private audioProcessor: AudioCueProcessor | null = null
  private listener: YargNetworkListener | null = null
  private rb3Handler: CueHandler | null = null
  private rb3Processor: Rb3StageKitCueProcessor | null = null
  private rb3DirectProcessor: Rb3StageKitDirectProcessor | null = null
  private readonly rb3Input = new EventEmitter()
  private stageKitState: StageKitPersistentState = { strobeState: 'Strobe_Off', fogState: false }
  private readonly throttles = new Map<WireSenderId, SenderThrottle>()

  constructor(private readonly options: WireRunOptions) {
    const { rigs, clock, onSend, forward } = options
    const [rig] = rigs
    if (!rig) {
      throw new Error('A wire run needs a rig')
    }
    this.masterOutput = options.masterOutput ?? new MasterOutputState()
    this.fanout = new ChainFanout(this.masterOutput)
    this.chain = new RigChain({
      rigId: rig.id,
      rigLabel: rig.name,
      config: rig.config,
      clock,
      outputPacing: this.fanout.outputPacing,
    })
    this.fanout.setChains([this.chain])
    const wireIds = options.senders ?? ['sacn']
    const sendNow = (wireId: WireSenderId, buffer: Record<number, number>): Promise<boolean> => {
      onSend({ ms: clock.getCurrentTimeMs(), wireId, buffer: { ...buffer } })
      return forward ? forward(wireId, buffer) : Promise.resolve(true)
    }
    const senderRates: number[] = []
    for (const wireId of wireIds) {
      const intervalMs = hzToThrottleIntervalMs(options.senderRatesHz?.[wireId] ?? 0)
      if (intervalMs <= 0) continue
      senderRates.push(1000 / intervalMs)
      this.throttles.set(
        wireId,
        new SenderThrottle(
          intervalMs,
          () => clock.getCurrentTimeMs(),
          (buffer) => sendNow(wireId, buffer),
        ),
      )
    }
    // The slowest sender's rate, as the app records it for the flash sizes cues read.
    this.fanout.outputPacing.setWireRateHz(senderRates.length > 0 ? Math.min(...senderRates) : 0)
    const senders: PublisherSenders = {
      getEnabledWireSenders: () => wireIds,
      isIpcEnabled: () => false,
      sendIpc: () => {},
      send: (wireId, buffer, options) => {
        const throttle = this.throttles.get(wireId)
        if (!throttle) return sendNow(wireId, buffer)
        return options?.atOnce ? throttle.sendAtOnce(buffer) : throttle.send(buffer)
      },
    }
    this.publisher = new DmxPublisher(senders, null, this.fanout.strobeState, {
      faultHold: new OutputFaultHold(),
      outputRateHz: options.outputRateHz ?? 44,
      masterOutput: this.masterOutput,
      getLagCompensationMs: () => options.lagCompensationMs ?? 0,
      getFixtureTemplate: options.getFixtureTemplate,
      outputPacing: this.fanout.outputPacing,
    })
    this.publisher.setRigChains([
      { rigId: this.chain.rigId, lightStateManager: this.chain.lightStateManager },
    ])
    this.publisher.updateActiveRigs(rigs)
  }

  /** Takes the wire with `buffer`, as the DMX Console open on `rigId` sends it. */
  public console(rigId: string, buffer: Record<number, number>): void {
    const rig = this.options.rigs.find((candidate) => candidate.id === rigId)
    if (!rig) {
      throw new Error(`The console names rig '${rigId}', which is not active`)
    }
    this.publisher.setManualBuffer(buffer, rig)
  }

  /** The YARG input, built on first use with the lighting library and motion cue chosen. */
  public yarg(): YargNetworkListener {
    if (this.listener) {
      return this.listener
    }
    const registry = getCueRegistry('yarg')
    const library = this.options.yargLibrary ?? 'yarg-stagekit'
    holdToLibrary(registry, library)
    const handler = this.netCueHandler(registry)
    this.chain.cueHandlers.yarg = handler
    this.yargHandler = handler
    this.listener = new YargNetworkListener(this.fanout.cueRuntime('yarg'))
    return this.listener
  }

  /** The audio cue handler, built on first use with the audio library chosen. */
  public audio(): AudioCueHandler {
    if (this.audioHandler) {
      return this.audioHandler
    }
    const library = this.options.audioLibrary
    if (library === undefined) {
      throw new Error('An audio step needs an audio library')
    }
    const registry = AudioCueRegistry.getInstance()
    registry.setEnabledGroups([library])
    const handler = new AudioCueHandler(this.chain.dmxLightManager, this.chain.sequencer, {
      strobeState: this.fanout.strobeState,
      motionCoordinator: createAudioMotionCoordinator(MANUAL_MOTION_TIMING),
    })
    setManualMotion(handler, registry, this.options.motion ?? null)
    this.chain.audioCueHandler = handler
    this.audioHandler = handler
    return handler
  }

  /**
   * What each audio frame goes to: the audio cue handler, or the audio processor with audio
   * strobes on when the run takes its strobe from the energy trigger.
   */
  public audioFrames(getState: () => AudioFrameState): Pick<AudioFrameDriver, 'dispatch'> {
    if (!this.options.audioTrigger) {
      return new AudioFrameDriver(this.audio(), getState, () => this.beat())
    }
    const processor = this.triggeredAudio()
    return {
      dispatch: async (transient = {}) => {
        const state = getState()
        processor.setActiveCueType(state.cue)
        processor.processAudioData(audioAnalysisFrame(state, transient.beat !== undefined))
      },
    }
  }

  /** The audio processor, built and started on first use with the audio library chosen. */
  private triggeredAudio(): AudioCueProcessor {
    if (this.audioProcessor) {
      return this.audioProcessor
    }
    const library = this.options.audioLibrary
    if (library === undefined) {
      throw new Error('An audio step needs an audio library')
    }
    const registry = AudioCueRegistry.getInstance()
    registry.setEnabledGroups([library])
    const processor = new AudioCueProcessor(
      this.fanout,
      noopRuntimeBroadcaster(),
      { ...DEFAULT_AUDIO_CONFIG, enabled: true, strobeEnabled: true },
      MANUAL_MOTION_TIMING,
    )
    setManualMotion(processor, registry, this.options.motion ?? null)
    processor.start()
    this.audioProcessor = processor
    return processor
  }

  /** A YARG or RB3 cue handler on this chain, with the manual motion cue when there is one. */
  private netCueHandler(registry: ReturnType<typeof getCueRegistry>): CueHandler {
    const handler = new CueHandler(this.chain.dmxLightManager, this.chain.sequencer, {
      registry,
      strobeState: this.fanout.strobeState,
      starPowerShows: this.fanout.starPowerShows,
      lookHeld: this.fanout.lookHeld,
      ...MANUAL_MOTION_TIMING,
    })
    setManualMotion(handler, registry, this.options.motion ?? null)
    return handler
  }

  /** Builds RB3 in the chosen mode, in game, listening on the StageKit input. */
  private startRb3(): void {
    if (this.options.rb3Mode === 'direct') {
      this.rb3DirectProcessor = new Rb3StageKitDirectProcessor(this.fanout)
      this.rb3DirectProcessor.startListening(this.rb3Input)
    } else {
      const registry = getCueRegistry('rb3')
      const library = this.options.rb3Library ?? 'rb3-stagekit'
      registry.setEnabledGroups([library])
      registry.setActiveGroups([library])
      const handler = this.netCueHandler(registry)
      this.chain.cueHandlers.rb3 = handler
      this.rb3Handler = handler
      this.rb3Processor = new Rb3StageKitCueProcessor(this.fanout.cueRuntime('rb3'))
      this.rb3Processor.startListening(this.rb3Input)
    }
    this.rb3Input.emit('rb3e:packet')
    this.rb3Input.emit('rb3e:gameState', {
      gameState: 'InGame',
      platform: 'RB3E',
      timestamp: Date.now(),
      cueData: null,
    })
  }

  /**
   * Hands one RB3E StageKit datagram's two bytes to RB3, as the RB3E listener does: parsed with the
   * strobe and fog state the last one left, then to the cue processor (cue mode) or the direct
   * processor (direct mode). The first call starts RB3 in game.
   */
  public stageKit(left: number, right: number): void {
    if (!this.rb3Processor && !this.rb3DirectProcessor) {
      this.startRb3()
    }
    const { data, state } = parseStageKitData(left, right, this.stageKitState, Date.now())
    this.stageKitState = state
    this.rb3Input.emit('rb3e:packet')
    this.rb3Input.emit('stagekit:data', data)
  }

  /** Sets the master dimmer level, the blackout latch and the strobe gate, as the sidebar does. */
  public setMasterOutput(update: Partial<MasterOutputSnapshot>): void {
    this.masterOutput.update(update)
  }

  /** Raises a beat on the rig's sequencer, as the audio processor does on a detected beat. */
  public beat(): void {
    this.chain.sequencer.onBeat()
  }

  /** Tears down the handlers, publisher, strobe slot and chain. The clock belongs to the caller. */
  public dispose(): void {
    try {
      this.rb3DirectProcessor?.stopListening(this.rb3Input)
      this.rb3DirectProcessor?.destroy()
      this.rb3Processor?.destroy()
      this.rb3Handler?.shutdown()
      this.yargHandler?.shutdown()
      this.audioHandler?.destroy()
      this.audioProcessor?.shutdown()
      this.publisher.shutdown()
    } finally {
      this.throttles.forEach((throttle) => throttle.stop())
      this.rb3Processor = null
      this.rb3DirectProcessor = null
      this.rb3Handler = null
      this.yargHandler = null
      this.audioHandler = null
      this.audioProcessor = null
      this.fanout.strobeState.dispose()
      this.chain.dispose()
    }
  }
}
