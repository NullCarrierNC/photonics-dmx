import { EventEmitter } from 'events'
import type { LiveInput } from '../../shared/liveInput'
import { DmxLightManager } from '../../photonics-dmx/controllers/DmxLightManager'
import { ILightingController } from '../../photonics-dmx/controllers/sequencer/interfaces'
import { YargNetworkListener } from '../../photonics-dmx/listeners/YARG/YargNetworkListener'
import { Rb3eNetworkListener } from '../../photonics-dmx/listeners/RB3/Rb3eNetworkListener'
import { Rb3MenuCueHandler } from '../../photonics-dmx/cueHandlers/Rb3MenuCueHandler'
import { CueHandler } from '../../photonics-dmx/cueHandlers/CueHandler'
import { getCueRegistry } from '../../photonics-dmx/cues/registries/cueRegistries'
import { CueType, type CueData, type PostProcessing } from '../../photonics-dmx/cues/types/cueTypes'
import type { CueRuntime } from '../../photonics-dmx/cueHandlers/CueRuntime'
import type { NetCueMode } from '../../photonics-dmx/cues/types/nodeCueTypes'
import { ProcessorManager } from '../../photonics-dmx/processors/ProcessorManager'
import type { ProcessingMode } from '../../photonics-dmx/processors/ProcessorManager'
import { RENDERER_RECEIVE } from '../../shared/ipcChannels'
import type { PacketFormatWarning } from '../../shared/notices'
import type { Rb3RunningMode } from '../../shared/ipc/listenerTypes'
import type { IpcErrorResult, IpcSuccessResult } from '../../shared/ipcTypes'
import { createLogger } from '../../shared/logger'
import { TeardownSteps } from '../../photonics-dmx/helpers/teardownSteps'
import type { RuntimeBroadcaster } from '../../photonics-dmx/runtime/broadcaster'
import { buildDomainChainHandlers } from './cueRuntimeDomains'
import type { RigChain } from './RigChain'
import { clearAndBlackOutChains } from './chainBlackout'
import { drivesNoRig, NO_ACTIVE_RIG_REFUSAL } from './noRigChain'
import { rb3DirectModeNotice, rb3DirectModeRefusal } from './rb3DirectRigFit'
import type { ChainFanout } from './ChainFanout'
import type { ControllerLifecycle } from './ControllerLifecycle'
import type { ConfigurationManager } from '../../services/configuration/ConfigurationManager'
import { normalizeRb3ProcessingMode } from '../../services/configuration/configurationDefaults'
const log = createLogger('ListenerCoordinator')

export interface ListenerCoordinatorDeps {
  getDmxLightManager: () => DmxLightManager | null
  getEffectsController: () => ILightingController | null
  getRigChains: () => RigChain[]
  getChainFanout: () => ChainFanout
  getMotionEnabled: () => boolean
  getActiveYargMotionCueRef: () => { groupId: string; cueId: string } | null
  getMotionCueMinimumHoldMs: () => number
  getMotionCueProbabilityPercent: () => number
  getActiveRb3MotionCueRef: () => { groupId: string; cueId: string } | null
  getRb3MotionCueMinimumHoldMs: () => number
  getRb3MotionCueProbabilityPercent: () => number
  getRb3MotionCueDurationRangeSec: () => { min: number; max: number }
  /** The RB3 lighting switch timer range (seconds) the primary-group rotation draws from. */
  getRb3LightingSwitchRangeSec: () => { min: number; max: number }
  /** False is the RB3 lighting `oncePerSong` mode: hold one primary group for the whole song. */
  getRb3RotationEnabled: () => boolean
  getFallbackCueTimeMs: () => number
  /** Milliseconds a YARG lighting cue may hold before the next beat moves it to another group. */
  getCueMaxLifetimeMs: () => number
  /** Applies the venue effect YARG reports to DMX output. */
  setVenuePostProcessing: (state: PostProcessing) => void
  sendSenderError: (message: string) => void
  sendToAllWindows: (channel: string, payload: unknown) => void
  runtimeBroadcaster: RuntimeBroadcaster
  /** The input that owns the rig, which each start and stop announcement carries. */
  getLiveInput: () => LiveInput | null
  setCueHandlerRef: (h: CueHandler | null) => void
  setRb3CueHandlerRef: (h: CueHandler | null) => void
  getRb3ProcessingMode: () => ProcessingMode
  /**
   * Wrap a domain's runtime before the listener or processor consumes it, so an additional
   * consumer can be teed onto the same cue stream. Returns the base runtime when absent.
   */
  decorateCueRuntime?: (domain: NetCueMode, base: CueRuntime) => CueRuntime
  /** Each YARG frame cue dispatch reads, for the accessory triggers. */
  onYargFrame?: (frame: CueData) => void
  /** The fog state each RB3E StageKit packet or menu leaves. */
  onRb3Fog?: (fog: boolean) => void
  /** A game session ended: a game listener stopped, whatever stopped it, or YARG quit. */
  onGameSessionEnded?: () => void
  /** The running game listener has heard nothing for its silence window. */
  onGameQuiet?: () => void
}

export class ListenerCoordinator {
  private yargListener: YargNetworkListener | null = null
  private rb3eListener: Rb3eNetworkListener | null = null
  private processorManager: ProcessorManager | null = null
  private cueHandler: CueHandler | null = null
  private rb3CueHandler: CueHandler | null = null
  private isYargEnabled = false
  private isRb3Enabled = false
  private rb3TeardownPromise: Promise<void> | null = null
  private readonly domainRuntimes: Partial<Record<NetCueMode, CueRuntime>> = {}
  /** Every cue the primary handlers and the RB3 direct processor handle, whichever exist now. */
  private readonly cueHandledEvents = new EventEmitter()
  private readonly forwardCueHandled = (data: CueData): void => {
    this.cueHandledEvents.emit('cueHandled', data)
  }
  /** The packet format warning each listener raised and still holds, which every window shows. */
  private readonly packetFormatWarnings = new Map<
    PacketFormatWarning['source'],
    PacketFormatWarning
  >()

  constructor(private readonly deps: ListenerCoordinatorDeps) {}

  /**
   * Follows every handled cue across listener switches and controller restarts, which replace the
   * handlers that emit them. Returns the unsubscribe.
   */
  public onCueHandled(listener: (data: CueData) => void): () => void {
    this.cueHandledEvents.on('cueHandled', listener)
    return () => {
      this.cueHandledEvents.off('cueHandled', listener)
    }
  }

  /**
   * Records whether a listener runs and tells every window, whatever started or stopped it. RB3's
   * announcement carries the mode its session runs.
   */
  private setListenerEnabled(listener: 'yarg' | 'rb3', enabled: boolean): void {
    if (!enabled) {
      this.withdrawPacketFormatWarning(listener === 'yarg' ? 'yarg' : 'rb3e')
      this.deps.onGameSessionEnded?.()
    }
    if (listener === 'yarg') {
      this.isYargEnabled = enabled
      this.deps.sendToAllWindows(RENDERER_RECEIVE.LISTENER_ENABLED_CHANGED, {
        listener,
        enabled,
        liveInput: this.deps.getLiveInput(),
      })
      return
    }
    this.isRb3Enabled = enabled
    this.deps.sendToAllWindows(RENDERER_RECEIVE.LISTENER_ENABLED_CHANGED, {
      listener,
      enabled,
      mode: this.getRb3Mode(),
      liveInput: this.deps.getLiveInput(),
    })
  }

  private raisePacketFormatWarning(warning: PacketFormatWarning): void {
    this.packetFormatWarnings.set(warning.source, warning)
    this.sendPacketFormatWarnings()
  }

  /** Drops a source's warning once its stream reads again or its listener stops. */
  private withdrawPacketFormatWarning(source: PacketFormatWarning['source']): void {
    if (this.packetFormatWarnings.delete(source)) this.sendPacketFormatWarnings()
  }

  private sendPacketFormatWarnings(): void {
    this.deps.sendToAllWindows(
      RENDERER_RECEIVE.PACKET_FORMAT_WARNINGS,
      this.getPacketFormatWarnings(),
    )
  }

  /** The packet format warnings held now, for a window that opens after one was raised. */
  public getPacketFormatWarnings(): PacketFormatWarning[] {
    return [...this.packetFormatWarnings.values()]
  }

  /** Refuses an input start while no rig is active, and turns that input's switch off. */
  private refuseWithoutRig(input: NetCueMode): IpcErrorResult {
    const message = NO_ACTIVE_RIG_REFUSAL
    log.warn(`Refusing to start ${input}: no rig is active`)
    const channel = input === 'yarg' ? RENDERER_RECEIVE.YARG_ERROR : RENDERER_RECEIVE.RB3_ERROR
    this.deps.sendToAllWindows(channel, { type: 'no-active-rig', message, autoDisabled: true })
    return { success: false, error: message }
  }

  /** Starts YARG. A listener that does not start answers as a failure. */
  public async enableYarg(
    isInitialized: boolean,
    initAsync: () => Promise<void>,
  ): Promise<IpcSuccessResult | IpcErrorResult> {
    if (!isInitialized) {
      log.info('Initializing system before enabling YARG')
      await initAsync()
    }
    return this.enableYargInternal()
  }

  public async enableYargInternal(): Promise<IpcSuccessResult | IpcErrorResult> {
    if (this.isYargEnabled) {
      log.info('YARG is already enabled')
      return { success: true }
    }
    const chains = this.deps.getRigChains()
    if (drivesNoRig(chains)) return this.refuseWithoutRig('yarg')
    if (this.isRb3Enabled || this.rb3TeardownPromise) {
      await this.disableRb3()
    }
    this.buildChainHandlers(chains, 'yarg')
    if (this.yargListener) {
      await this.yargListener.shutdown()
    }
    // The listener calls into the fanout, which iterates every chain's handler.
    this.domainRuntimes.yarg = this.decorate('yarg', this.deps.getChainFanout().cueRuntime('yarg'))
    const listener = new YargNetworkListener(this.domainRuntimes.yarg, {
      getFallbackCueTimeMs: this.deps.getFallbackCueTimeMs,
      getCueMaxLifetimeMs: this.deps.getCueMaxLifetimeMs,
      onCueLifetimeChange: (p) =>
        this.deps.sendToAllWindows(RENDERER_RECEIVE.YARG_CUE_LIFETIME_DEADLINE, p),
      onVenuePostProcessing: this.deps.setVenuePostProcessing,
      onFrame: this.deps.onYargFrame,
      onQuiet: this.deps.onGameQuiet,
    })
    this.yargListener = listener
    listener.on(
      'yarg-error',
      (errorData: {
        type: string
        message: string
        datagramVersion?: number
        severity?: 'error' | 'warning'
      }) => {
        if (errorData.severity === 'warning') {
          log.warn('YARG Listener Warning:', errorData)
        } else {
          log.error('YARG Listener Error:', errorData)
        }
        // A listener this session no longer owns has nothing left to tear down.
        if (this.yargListener !== listener) return
        if (errorData.type === 'yarg-shutdown') this.deps.onGameSessionEnded?.()
        // A runtime socket error closes the socket, so the listener is off whatever the toggle
        // says. Clear the enabled flag too, so the UI reports it off and a re-enable can start
        // it again, and leave the rig dark as a disable does. A cue that fails to stop is
        // logged and the rest of the teardown still runs.
        const stopped = errorData.severity !== 'warning' && errorData.type === 'runtime-error'
        if (stopped) {
          const steps = new TeardownSteps(log)
          this.yargListener = null
          this.setListenerEnabled('yarg', false)
          this.deps.setVenuePostProcessing('Default')
          steps.run('ending the YARG runtime', () => this.notifyRuntimeDisabled('yarg'))
          this.clearChainHandlers('yarg', steps)
          void clearAndBlackOutChains(this.deps.getRigChains(), 'the YARG listener failing')
        }
        this.deps.sendToAllWindows(RENDERER_RECEIVE.YARG_ERROR, {
          type: errorData.type,
          message: errorData.message,
          severity: errorData.severity,
          datagramVersion: errorData.datagramVersion,
          ...(stopped ? { autoDisabled: true } : {}),
        })
      },
    )
    listener.on(
      'packet-format-unrecognised',
      ({ datagramVersion }: { datagramVersion?: number }) => {
        if (this.yargListener !== listener) return
        log.error(
          `YARG is sending network data this version of Photonics does not recognise. (${datagramVersion ?? 'version unread'})`,
        )
        this.raisePacketFormatWarning({
          source: 'yarg',
          ...(datagramVersion === undefined ? {} : { datagramVersion }),
        })
      },
    )
    listener.on('packet-format-readable', () => {
      if (this.yargListener !== listener) return
      log.info('YARG network data is readable again')
      this.withdrawPacketFormatWarning('yarg')
    })
    try {
      await listener.start()
      // A socket error between the bind and this point has already torn the session down and
      // told the renderer, so this enable ends with YARG off.
      if (this.yargListener !== listener) {
        return { success: false, error: 'The YARG listener stopped as it started.' }
      }
      this.setListenerEnabled('yarg', true)
      log.info('YARG listener enabled')
      return { success: true }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code
      const isPortInUse = code === 'EADDRINUSE'
      const message = isPortInUse
        ? 'YARG network port is already in use. Do you have YALCY or another app running? If so, you must quit it first.'
        : err instanceof Error
          ? err.message
          : String(err)
      log.error('Failed to start YARG listener:', err)
      this.yargListener = null
      this.setListenerEnabled('yarg', false)
      this.deps.setVenuePostProcessing('Default')
      this.notifyRuntimeDisabled('yarg')
      this.clearChainHandlers('yarg')
      this.deps.sendToAllWindows(RENDERER_RECEIVE.YARG_ERROR, {
        type: isPortInUse ? 'port-in-use' : 'start-failed',
        message,
        autoDisabled: true,
      })
      return { success: false, error: message }
    }
  }

  public async disableYarg(): Promise<void> {
    if (!this.isYargEnabled) return
    // Input, then cues, then output: every cue engine is stopped before the rig is cleared, so the
    // blackout is the last word on the lights. The socket closes synchronously, so no frame lands
    // past this line, and awaiting it last keeps the blackout in the toggle's own tick.
    // A cue that fails to stop still leaves the rig dark and YARG off, and its failure is thrown
    // once the rest has run.
    const steps = new TeardownSteps(log)
    const listenerClosing = this.yargListener?.shutdown()
    this.deps.setVenuePostProcessing('Default')
    steps.run('ending the YARG runtime', () => this.notifyRuntimeDisabled('yarg'))
    this.clearChainHandlers('yarg', steps)
    await clearAndBlackOutChains(this.deps.getRigChains(), 'disabling YARG')
    if (listenerClosing) {
      await listenerClosing
      this.yargListener = null
    }
    this.setListenerEnabled('yarg', false)
    steps.rethrowFirst()
  }

  /** Apply the optional runtime decorator for a domain, or pass the base runtime through. */
  private decorate(domain: NetCueMode, base: CueRuntime): CueRuntime {
    return this.deps.decorateCueRuntime?.(domain, base) ?? base
  }

  /** Tell a domain's runtime the listener is going away, so a decorator can clear its own state. */
  private notifyRuntimeDisabled(domain: NetCueMode): void {
    this.domainRuntimes[domain]?.onDisable?.()
    delete this.domainRuntimes[domain]
  }

  /**
   * Build one cue handler per rig chain in the domain's slot and expose the primary chain's handler
   * as that domain's shared reference. Each domain resolves against its own registry, so RB3 cue
   * mode's group, lock, consistency and motion state stay isolated from the YARG listener's.
   */
  private buildChainHandlers(chains: RigChain[], domain: NetCueMode): void {
    const motion =
      domain === 'yarg'
        ? {
            getMotionCueMinimumHoldMs: this.deps.getMotionCueMinimumHoldMs,
            getMotionCueProbabilityPercent: this.deps.getMotionCueProbabilityPercent,
            getActiveMotionCueRef: this.deps.getActiveYargMotionCueRef,
          }
        : {
            getMotionCueMinimumHoldMs: this.deps.getRb3MotionCueMinimumHoldMs,
            getMotionCueProbabilityPercent: this.deps.getRb3MotionCueProbabilityPercent,
            getActiveMotionCueRef: this.deps.getActiveRb3MotionCueRef,
          }
    const primary = buildDomainChainHandlers(domain, chains, {
      ...motion,
      getMotionEnabled: this.deps.getMotionEnabled,
      runtimeBroadcaster: this.deps.runtimeBroadcaster,
      strobeState: this.deps.getChainFanout().strobeState,
      starPowerShows: this.deps.getChainFanout().starPowerShows,
      lookHeld: this.deps.getChainFanout().lookHeld,
      replaceExisting: true,
    })
    primary?.addCueHandledListener(this.forwardCueHandled)
    if (domain === 'yarg') {
      this.cueHandler = primary
      this.deps.setCueHandlerRef(primary)
    } else {
      this.rb3CueHandler = primary
      this.deps.setRb3CueHandlerRef(primary)
    }
  }

  /**
   * Shutdown every chain's handler for a domain and drop the shared reference. Each handler's
   * shutdown ends any open song, so the registry's once-per-song and motion locks don't survive the
   * session. Safe to call when no handlers exist. Every handler is shut down and dropped whatever
   * one throws, and the first failure goes to `steps`, or is thrown at the end without them.
   */
  private clearChainHandlers(domain: NetCueMode, steps?: TeardownSteps): void {
    const run = steps ?? new TeardownSteps(log)
    for (const chain of this.deps.getRigChains()) {
      const handler = chain.cueHandlers[domain]
      if (handler) {
        run.run(`shutting down the ${domain} cue handler for rig ${chain.rigId}`, () =>
          handler.shutdown(),
        )
        chain.cueHandlers[domain] = null
      }
    }
    if (domain === 'yarg') {
      this.cueHandler = null
      this.deps.setCueHandlerRef(null)
    } else {
      this.rb3CueHandler = null
      this.deps.setRb3CueHandlerRef(null)
    }
    if (!steps) run.rethrowFirst()
  }

  /** Starts RB3. A session that does not start answers as a failure. */
  public async enableRb3(
    isInitialized: boolean,
    initAsync: () => Promise<void>,
  ): Promise<IpcSuccessResult | IpcErrorResult> {
    if (!isInitialized) {
      log.info('Initializing system before enabling RB3')
      await initAsync()
    }
    return this.enableRb3Internal()
  }

  public async enableRb3Internal(): Promise<IpcSuccessResult | IpcErrorResult> {
    // A runtime error or a manual disable may still be tearing down the previous session. Joining
    // it here keeps that teardown from acting on the session this call is about to build.
    await this.rb3TeardownPromise
    if (this.isRb3Enabled) {
      log.info('RB3 is already enabled')
      return { success: true }
    }
    const chains = this.deps.getRigChains()
    if (drivesNoRig(chains)) return this.refuseWithoutRig('rb3')
    const mode = this.deps.getRb3ProcessingMode()
    // Direct mode maps the Stage Kit LEDs onto at least four lights. With no rig that size it
    // would answer success and drive nothing, so the switch stays off and says why.
    const refusal = mode === 'direct' ? rb3DirectModeRefusal(chains) : null
    if (refusal) {
      log.warn(`Refusing RB3 direct mode: ${refusal}`)
      this.deps.sendToAllWindows(RENDERER_RECEIVE.RB3_ERROR, {
        type: 'rig-too-small',
        message: refusal,
        autoDisabled: true,
      })
      return { success: false, error: refusal }
    }
    if (this.isYargEnabled) {
      await this.disableYarg()
    }
    this.clearChainHandlers('yarg')

    // One menu-cue handler per chain so menu lighting renders independently on each rig.
    for (const chain of chains) {
      if (chain.rb3MenuCueHandler) {
        chain.rb3MenuCueHandler.shutdown()
      }
      chain.rb3MenuCueHandler = new Rb3MenuCueHandler(chain.dmxLightManager, chain.sequencer)
    }
    // Cue mode dispatches an always-active RB3 cue to each chain's own RB3 cue handler (resolved
    // against the RB3 cue registry), driven by the RB3 chain runtime. Direct mode drives the
    // sequencer straight from the packet stream and needs no cue handlers.
    let cueRuntime: CueRuntime | undefined
    if (mode === 'cue') {
      this.buildChainHandlers(chains, 'rb3')
      cueRuntime = this.decorate('rb3', this.deps.getChainFanout().cueRuntime('rb3'))
      this.domainRuntimes.rb3 = cueRuntime
    }
    // The processor takes the chain fanout for menu dispatch (playMenuFrame / clear to each rig's
    // RB3 menu handler) and, in cue mode, the RB3 chain runtime for gameplay cue dispatch.
    log.info(`ListenerCoordinator: Creating ProcessorManager with mode: ${mode}`)
    this.processorManager = new ProcessorManager(this.deps.getChainFanout(), {
      mode,
      cueRuntime,
      getRb3LightingSwitchRangeSec: this.deps.getRb3LightingSwitchRangeSec,
      getRb3MotionCueDurationRangeSec: this.deps.getRb3MotionCueDurationRangeSec,
      getRb3PrimaryGroupPool: () => getCueRegistry('rb3').getActiveGroupsImplementing(CueType.RB3),
      pickRb3PrimaryGroup: (pool) => getCueRegistry('rb3').pickGroupByWeight(pool),
      getRb3RotationEnabled: this.deps.getRb3RotationEnabled,
      onRb3PrimaryCueChange: (p) =>
        this.deps.sendToAllWindows(RENDERER_RECEIVE.RB3_GAME_MODE_CUE_CHANGE, { groupId: p }),
      onRb3GameModeScheduleChange: (p) =>
        this.deps.sendToAllWindows(RENDERER_RECEIVE.RB3_GAME_MODE_DEADLINE, p),
      onQuiet: this.deps.onGameQuiet,
    })
    this.processorManager.setCueHandler(this.deps.getChainFanout())
    this.processorManager.on('cueHandled', this.forwardCueHandled)
    const listener = new Rb3eNetworkListener()
    this.rb3eListener = listener
    listener.on('rb3e:fog', (fog: boolean) => this.deps.onRb3Fog?.(fog))
    listener.on('rb3-error', (errorData: { type: string; message: string }) => {
      log.error('RB3 Listener Error:', errorData)
      // A listener this session no longer owns has nothing left to tear down.
      if (this.rb3eListener !== listener) return
      // A manual disable or an earlier error may already be tearing this session down. Only the
      // call that starts the teardown tells the renderer to un-toggle, so a race between the two
      // never sends two notices for the one failure. The session may still be starting, in which
      // case the enable below sees the teardown and does not mark RB3 enabled.
      const startsTeardown = !this.rb3TeardownPromise
      this.teardownRb3({ blackout: true }).catch((error) =>
        log.error('Error tearing down RB3 after a runtime error:', error),
      )
      if (startsTeardown) {
        this.deps.sendToAllWindows(RENDERER_RECEIVE.RB3_ERROR, {
          type: errorData.type,
          message: errorData.message,
          autoDisabled: true,
        })
      }
    })
    listener.on('packet-format-unrecognised', () => {
      if (this.rb3eListener !== listener) return
      log.error('RB3E is sending a packet format this version does not recognise')
      this.raisePacketFormatWarning({ source: 'rb3e' })
    })
    listener.on('packet-format-readable', () => {
      if (this.rb3eListener !== listener) return
      log.info('RB3E network data is readable again')
      this.withdrawPacketFormatWarning('rb3e')
    })
    this.processorManager.setNetworkListener(listener)
    // Enable only once the socket is listening. On a bind failure (e.g. port in use) the RB3
    // surface is torn back down and the renderer is told to un-toggle, so the UI never shows an
    // enabled listener that receives nothing.
    try {
      await listener.start()
      // A socket error between the bind and this point has already started tearing the session
      // down and told the renderer. Wait for that teardown so this enable ends with it.
      if (this.rb3eListener !== listener || this.rb3TeardownPromise) {
        await this.rb3TeardownPromise
        return { success: false, error: 'The RB3E listener stopped as it started.' }
      }
      this.setListenerEnabled('rb3', true)
      log.info(`RB3 listener enabled in ${mode} StageKit mode`)
      const notice = mode === 'direct' ? rb3DirectModeNotice(chains) : null
      if (notice) this.deps.sendToAllWindows(RENDERER_RECEIVE.RB3_ERROR, notice)
      return { success: true }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code
      const isPortInUse = code === 'EADDRINUSE'
      const message = isPortInUse
        ? 'RB3E network port is already in use. Is another lighting app or instance running? If so, you must quit it first.'
        : err instanceof Error
          ? err.message
          : String(err)
      log.error('Failed to start RB3E listener:', err)
      this.rb3eListener = null
      this.setListenerEnabled('rb3', false)
      this.processorManager.destroy()
      this.processorManager = null
      this.notifyRuntimeDisabled('rb3')
      this.clearChainHandlers('rb3')
      for (const chain of chains) {
        if (chain.rb3MenuCueHandler) {
          chain.rb3MenuCueHandler.shutdown()
          chain.rb3MenuCueHandler = null
        }
      }
      this.deps.sendToAllWindows(RENDERER_RECEIVE.RB3_ERROR, {
        type: isPortInUse ? 'port-in-use' : 'start-failed',
        message,
        autoDisabled: true,
      })
      return { success: false, error: message }
    }
  }

  /** Serialized, idempotent RB3 shutdown shared by manual disable and runtime auto-disable. */
  private async teardownRb3(options: { blackout: boolean }): Promise<void> {
    if (this.rb3TeardownPromise) {
      return this.rb3TeardownPromise
    }
    this.rb3TeardownPromise = this.doTeardownRb3(options).finally(() => {
      this.rb3TeardownPromise = null
    })
    return this.rb3TeardownPromise
  }

  private async doTeardownRb3(options: { blackout: boolean }): Promise<void> {
    if (!this.isRb3Enabled && !this.rb3eListener && !this.processorManager) {
      return
    }
    this.setListenerEnabled('rb3', false)
    // Input, then cues, then output, as disableYarg does. The socket closes synchronously and
    // destroying the processors stops the keepalive and the menu pump generating frames of their
    // own, so the blackout below is the last word on the lights rather than something a late
    // packet or a local tick can undo.
    // A processor or cue that fails to stop still leaves the rig dark, and its failure is thrown
    // once the rest has run.
    const steps = new TeardownSteps(log)
    const listenerClosing = this.rb3eListener?.shutdown()
    const processorManager = this.processorManager
    this.processorManager = null
    if (processorManager) {
      steps.run('destroying the RB3 processors', () => processorManager.destroy())
    }
    steps.run('ending the RB3 runtime', () => this.notifyRuntimeDisabled('rb3'))
    this.clearChainHandlers('rb3', steps)
    for (const chain of this.deps.getRigChains()) {
      const menuHandler = chain.rb3MenuCueHandler
      if (menuHandler) {
        steps.run(`shutting down the RB3 menu cue handler for rig ${chain.rigId}`, () =>
          menuHandler.shutdown(),
        )
        chain.rb3MenuCueHandler = null
      }
    }
    if (options.blackout) {
      await clearAndBlackOutChains(this.deps.getRigChains(), 'disabling RB3')
    }
    // Awaited last, so the blackout stays in the toggle's own tick.
    if (listenerClosing) {
      await listenerClosing
      this.rb3eListener = null
    }
    steps.rethrowFirst()
  }

  public async disableRb3(): Promise<void> {
    if (this.rb3TeardownPromise) {
      await this.rb3TeardownPromise
      return
    }
    if (!this.isRb3Enabled) return
    await this.teardownRb3({ blackout: true })
  }

  public getRb3Mode(): Rb3RunningMode {
    if (!this.isRb3Enabled || !this.processorManager) {
      return 'none'
    }
    return this.processorManager.getCurrentMode()
  }

  public getRb3ProcessorStats(): ReturnType<ProcessorManager['getProcessorStats']> | null {
    if (!this.isRb3Enabled || !this.processorManager) {
      return null
    }
    return this.processorManager.getProcessorStats()
  }

  public getIsYargEnabled(): boolean {
    return this.isYargEnabled
  }

  /** The Max Cue Time countdown YARG last announced, none while no YARG listener runs. */
  public getCueLifetimeSchedule(): ReturnType<YargNetworkListener['getCueLifetimeSchedule']> {
    return this.yargListener?.getCueLifetimeSchedule() ?? { deadlineMs: null, pending: false }
  }

  public getIsRb3Enabled(): boolean {
    return this.isRb3Enabled
  }

  public getCueHandler(): CueHandler | null {
    return this.cueHandler
  }

  public getRb3CueHandler(): CueHandler | null {
    return this.rb3CueHandler
  }

  public getProcessorManager(): ProcessorManager | null {
    return this.processorManager
  }
}

/**
 * Bring a running RB3 session onto the saved processing mode. The coordinator reads the mode
 * when RB3 is enabled, so a change while it runs is applied by ending the session and starting
 * it again, as one queued op so no toggle or restart interleaves. A session already on the
 * saved mode, no session, or a graph held failed (its fault response is switching RB3 off, and
 * the saved mode applies at the next enable) is left alone. It is refused once a shutdown has
 * begun.
 */
export async function cycleRb3OntoSavedMode(
  rb3: Pick<ListenerCoordinator, 'getIsRb3Enabled' | 'getRb3Mode' | 'disableRb3' | 'enableRb3'>,
  deps: {
    lifecycle: Pick<ControllerLifecycle, 'runQueuedChange' | 'isFaulted'>
    config: Pick<ConfigurationManager, 'getPreference'>
    isInitialized: () => boolean
    init: () => Promise<void>
    stopSimulations: () => Promise<void>
  },
): Promise<void> {
  await deps.lifecycle.runQueuedChange('RB3 mode change', async () => {
    if (!rb3.getIsRb3Enabled() || deps.lifecycle.isFaulted()) return
    const saved = normalizeRb3ProcessingMode(deps.config.getPreference('rb3Prefs')?.processingMode)
    if (rb3.getRb3Mode() === saved) return
    // RB3 already holds the rig, so audio is off.
    await rb3.disableRb3()
    await deps.stopSimulations()
    await rb3.enableRb3(deps.isInitialized(), deps.init)
  })
}
