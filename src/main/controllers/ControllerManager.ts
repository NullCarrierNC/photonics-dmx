import { ConfigurationManager } from '../../services/configuration/ConfigurationManager'
import { liveInput, type LiveInput } from '../../shared/liveInput'
import { DmxLightManager } from '../../photonics-dmx/controllers/DmxLightManager'
import { DmxPublisher } from '../../photonics-dmx/controllers/DmxPublisher'
import { VenueFrameProcessor } from '../../photonics-dmx/controllers/VenueFrameProcessor'
import { MasterOutputState } from '../../photonics-dmx/controllers/MasterOutputState'
import { AccessoryOutputState } from '../../photonics-dmx/controllers/AccessoryOutputState'
import { OutputFaultHold } from '../../photonics-dmx/controllers/OutputFaultHold'
import { AccessoryRuntime } from '../../photonics-dmx/controllers/AccessoryRuntime'
import type { StrobeSlot } from '../../photonics-dmx/cues/types/cueTypes'
import type { DmxAccessory } from '../../photonics-dmx/types/accessories'
import { SenderManager } from '../../photonics-dmx/controllers/SenderManager'
import { CueHandler } from '../../photonics-dmx/cueHandlers/CueHandler'
import { ProcessorManager } from '../../photonics-dmx/processors/ProcessorManager'
import { app } from 'electron'
import { sendToAllWindows } from '../utils/windowUtils'
import { clearSenderErrorTracking } from '../senderErrorTracking'
import { setGlobalBrightnessConfig } from '../../photonics-dmx/helpers/dmxHelpers'
import { copyDefaultData } from '../utils/copyDefaultData'
import * as path from 'path'
import { EffectLoader } from '../../photonics-dmx/cues/node/loader/EffectLoader'

import { ILightingController } from '../../photonics-dmx/controllers/sequencer/interfaces'
import { ChainFanout } from './ChainFanout'
import { TestEffectRunner } from './TestEffectRunner'
import { MotionCueSimulator } from './MotionCueSimulator'
import { ListenerLifecycleController } from './ListenerLifecycleController'
import {
  SenderLifecycleController,
  type OutputSenderStateSnapshot,
} from './SenderLifecycleController'
import {
  ConsoleModeController,
  enterConsoleMode,
  leaveConsoleMode,
  settleGraphUp,
} from './ConsoleModeController'
import { cycleRb3OntoSavedMode } from './ListenerCoordinator'
import { RegistryInitializer } from './RegistryInitializer'
import { SimulationParticipants, type SimulationParticipant } from './SimulationParticipants'
import { ControllerLifecycle, LifecycleAbortedError } from './ControllerLifecycle'
import { ControllerGraph } from './ControllerGraph'
import { runControllerRestart } from './controllerRestart'
import { runControllerShutdown } from './controllerShutdown'
import { holdFailedAfterFault } from './uncaughtFault'
import {
  buildControllerCollaborators,
  type ControllerCollaborators,
  type ControllerHost,
} from './controllerWiring'
import { RENDERER_RECEIVE } from '../../shared/ipcChannels'
import type {
  CueFileLoadReport,
  IpcErrorResult,
  IpcSuccessResult,
  LifecyclePhase,
} from '../../shared/ipcTypes'
import { CUE_DOMAIN_BINDINGS, applyAllEnabledGroupsFromConfig } from './cueDomainBindings'
import type { NetCueMode } from '../../photonics-dmx/cues/types/nodeCueTypes'
import type { MotionCueRef } from '../../photonics-dmx/cues/types/cueTypes'
import { NodeCueLoader } from '../../photonics-dmx/cues/node/loader/NodeCueLoader'
/**
 * Runtime lifecycle of the main-process controller graph.
 *
 * Transitions (call graph):
 * - [construction] → `initializing` (until first successful `init()`)
 * - `init()` (cold): `initializing` or `failed` → `running`, or `consoleMode` while a console page
 *   holds the console, when complete. Idempotent when already initialized.
 * - `restartControllers()`: `running`, `consoleMode`, or `failed` → `restarting` for teardown/reinit, then
 *   `running` or `consoleMode` (restored) when complete. Overlapping calls share one in-flight restart.
 *   If `shutdown()` starts mid-restart, reinit is skipped and the failure is rethrown.
 * - `enableConsoleMode` (after success): `running` → `consoleMode`. `disableConsoleMode`: `consoleMode` → `running`.
 * - `shutdown()`: from `initializing` (if early exit), `running`, `restarting`, `consoleMode`, or `failed`
 *   → `shuttingDown` while teardown is in flight, then → `stopped` when teardown succeeds.
 *   If teardown rejects, phase stays at `shuttingDown` and `shutdown()` may be retried.
 * - `failed`: reinitialization after teardown did not complete, or an uncaught fault is held. Call
 *   `retryInit()` to recover.
 *
 * Concurrency:
 * - Listener toggles, audio included, console entry and restarts share one lifecycle queue
 *   (`runQueuedOp`), so no two of them ever interleave. Queued ops await any in-flight shutdown.
 * - `shutdown()` runs off the queue and must NEVER drain it: queued ops await the in-flight
 *   shutdown via `awaitShutdownWork`, so a shutdown that waited on the queue would deadlock
 *   against them.
 * - `init()` rejects with a `LifecycleAbortedError` if called while shutting down.
 */
// LifecyclePhase is owned by `shared/ipcTypes` so the renderer hook can reference the same union.
export type { LifecyclePhase } from '../../shared/ipcTypes'

export { LifecycleAbortedError } from './ControllerLifecycle'

/**
 * Collaborators a caller can supply instead of the ones this builds for itself.
 *
 * Production passes nothing. Tests pass a configuration store so constructing a manager does not
 * reach the real config files, plus any subset of collaborators (fakes for the sender, listener,
 * console, registry or simulator controllers) and a lifecycle, which is what lets them drive a
 * normally constructed instance rather than assembling one field by field off the prototype.
 */
export interface ControllerManagerDeps {
  config?: ConfigurationManager
  collaborators?: Partial<ControllerCollaborators>
  lifecycle?: ControllerLifecycle
  graph?: ControllerGraph
}

export class ControllerManager {
  private config: ConfigurationManager
  /**
   * Master dimmer, blackout latch and strobe output gate. Owned here for the same reason as
   * {@link venueFrameProcessor}: a publisher rebuild must not release a blackout the operator
   * armed, and the graph seeds only the two halves that persist, on its first build.
   */
  private readonly masterOutput = new MasterOutputState()
  /**
   * Listener / processor surface that dispatches each incoming event to every chain's matching cue
   * handler. Held here so listener controllers read the current chains, and it holds input dispatch
   * from the moment a fault is marked until a restart or Retry lifts it.
   */
  private chainFanout = new ChainFanout(this.masterOutput, () => this.lifecycle.isFaulted())
  /**
   * The venue post-processing stage. Owned here rather than by the publisher so the effect YARG
   * reported survives a controller restart, and so publisher rebuilds do not drop it.
   */
  private readonly venueFrameProcessor = new VenueFrameProcessor()
  /** The DMX accessory channels, owned here so a publisher rebuild keeps what fires. */
  private readonly accessoryOutput = new AccessoryOutputState()
  /** Holds every output dark after a fault, owned here so a publisher rebuild keeps the hold. */
  private readonly faultHold = new OutputFaultHold()
  /** Turns fog, strobe, game and key triggers into accessory bursts. */
  private readonly accessoryRuntime: AccessoryRuntime
  /** The built controller-object graph: chains, clock, publisher, cue handlers, loaders. */
  private readonly graph: ControllerGraph

  private pendingValidationErrors: CueFileLoadReport[] = []
  private readonly simulations = new SimulationParticipants()

  private readonly testEffectRunner: TestEffectRunner
  /** RB3 cue-mode twin of {@link testEffectRunner}: dispatches through the RB3 chain runtime. */
  private readonly rb3TestEffectRunner: TestEffectRunner
  private readonly motionCueSimulator: MotionCueSimulator
  private readonly senderLifecycle: SenderLifecycleController
  private readonly listenerLifecycle: ListenerLifecycleController
  private readonly registryInit: RegistryInitializer
  private readonly consoleMode: ConsoleModeController

  private isInitialized = false
  /** The outputs a failed restart left off, which the next restart or Retry turns back on. */
  private sendersKeptForRetry: OutputSenderStateSnapshot | null = null
  /** Phase state, the op queue, and the in-flight restart and shutdown memos. */
  private readonly lifecycle: ControllerLifecycle
  /**
   * Invoked during restart and shutdown teardown so process-scoped consumers (the test effect
   * runners) drop state tied to the engine being torn down. A list, so consumers never overwrite
   * each other.
   */
  private readonly onControllerRestartListeners: Array<() => void> = []

  constructor(deps: ControllerManagerDeps = {}) {
    this.config = deps.config ?? new ConfigurationManager()
    this.lifecycle =
      deps.lifecycle ??
      new ControllerLifecycle((phase) => {
        sendToAllWindows(RENDERER_RECEIVE.LIFECYCLE_PHASE_CHANGED, phase)
      })
    this.accessoryRuntime = new AccessoryRuntime({
      output: this.accessoryOutput,
      master: this.masterOutput,
      liveInputEnabled: () => this.getLiveInput() !== null,
      inputsHeld: () => this.lifecycle.isFaulted(),
      consoleHoldsWire: () => this.consoleMode.isConsoleActive(),
      onStatesChanged: (states) =>
        sendToAllWindows(RENDERER_RECEIVE.ACCESSORY_STATES_CHANGED, states),
    })
    this.chainFanout.strobeState.on('change', (slot: StrobeSlot | null) => {
      this.accessoryRuntime.strobeChanged(slot !== null)
    })
    this.chainFanout.starPowerShows.on('change', (shows: boolean) => {
      this.accessoryRuntime.starPowerChanged(shows)
    })
    this.chainFanout.lookHeld.on('change', (held: boolean) => {
      this.accessoryRuntime.lookHeldChanged(held)
    })
    const collaborators = buildControllerCollaborators(this.asControllerHost(), deps.collaborators)
    this.senderLifecycle = collaborators.senderLifecycle
    this.testEffectRunner = collaborators.testEffectRunner
    this.rb3TestEffectRunner = collaborators.rb3TestEffectRunner
    this.motionCueSimulator = collaborators.motionCueSimulator
    this.listenerLifecycle = collaborators.listenerLifecycle
    this.registryInit = collaborators.registryInit
    this.consoleMode = collaborators.consoleMode
    this.addOnControllerRestart(() => {
      this.testEffectRunner.cancel()
      this.rb3TestEffectRunner.cancel()
      this.accessoryRuntime.stopAll()
    })
    this.simulations.add({ name: 'test effect', stop: () => this.stopTestEffect() })
    this.graph =
      deps.graph ??
      new ControllerGraph({
        getConfig: () => this.config,
        isRb3Enabled: () => this.getIsRb3Enabled(),
        isYargEnabled: () => this.getIsYargEnabled(),
        isAudioEnabled: () => this.getIsAudioEnabled(),
        getSenderManager: () => this.senderLifecycle.getSenderManager(),
        chainFanout: this.chainFanout,
        venueFrameProcessor: this.venueFrameProcessor,
        masterOutput: this.masterOutput,
        accessoryOutput: this.accessoryOutput,
        faultHold: this.faultHold,
      })
  }

  /** The host surface the collaborators are wired against. */
  private asControllerHost(): ControllerHost {
    return {
      getConfig: () => this.config,
      getChainFanout: () => this.chainFanout,
      getAccessoryRuntime: () => this.accessoryRuntime,
      getRigChains: () => this.graph.getChains(),
      getDmxLightManager: () => this.graph.getDmxLightManager(),
      getEffectsController: () => this.graph.getEffectsController(),
      getDmxPublisher: () => this.graph.getDmxPublisher(),
      getVenueFrameProcessor: () => this.venueFrameProcessor,
      ensureInitialized: () => this.init(),
      ensureChainsHaveHandlersForSimulation: (domain) =>
        this.ensureChainsHaveHandlersForSimulation(domain),
      setCueHandlerRef: (h) => this.graph.setCueHandler(h),
      setRb3CueHandlerRef: (h) => this.graph.setRb3CueHandler(h),
      getNodeCueLoader: () => this.graph.getNodeCueLoader(),
      setNodeCueLoader: (l) => this.graph.setNodeCueLoader(l),
      getEffectLoader: () => this.graph.getEffectLoader(),
      setEffectLoader: (l) => this.graph.setEffectLoader(l),
      pushValidationError: (e) => {
        this.pendingValidationErrors.push(e)
      },
      refreshAudioCueSelection: () => {
        this.refreshAudioCueSelection()
      },
      getIsAudioEnabled: () => this.getIsAudioEnabled(),
      getLiveInput: () => this.getLiveInput(),
      getLifecyclePhase: () => this.lifecycle.phase,
      pauseYarg: () => this.listenerLifecycle.yargRb3.disableYarg(),
      pauseRb3: () => this.listenerLifecycle.yargRb3.disableRb3(),
      pauseAudio: () => this.listenerLifecycle.audio.disableAudio(),
      restartControllers: () => this.restartControllers(),
    }
  }

  public getLifecyclePhase(): LifecyclePhase {
    return this.lifecycle.phase
  }

  /** Initialize all controllers and systems. */
  /** `afterFaultResponse` waits out a fault response stopping the inputs, as a Retry must. */
  public async init(options: { afterFaultResponse?: boolean } = {}): Promise<void> {
    if (options.afterFaultResponse) await this.lifecycle.awaitFaultResponse()
    if (this.isInitialized) {
      return
    }
    // The cold start, a retry, console mode, the simulation handlers and the listener toggles can
    // all ask for a graph at once, and they should get the same one.
    await this.lifecycle.runSharedInit(() => this.buildGraph())
  }

  private async buildGraph(): Promise<void> {
    if (this.lifecycle.phase === 'shuttingDown' || this.lifecycle.phase === 'stopped') {
      throw new LifecycleAbortedError(
        `ControllerManager.init aborted: shutdown in progress or already complete (phase=${this.lifecycle.phase})`,
      )
    }
    this.lifecycle.assertPhase(['initializing', 'restarting', 'failed'], 'init')
    const faultMark = this.lifecycle.faultMark()

    try {
      this.senderLifecycle.ensureSenderManager()
      this.graph.buildChains()
      for (const binding of CUE_DOMAIN_BINDINGS) {
        await this.registryInit.initializeCueRegistry(binding.domain)
      }
      const baseDir = path.join(app.getPath('appData'), 'Photonics.rocks')
      await copyDefaultData(process.resourcesPath, baseDir)
      await this.registryInit.initializeEffectLoader() // effects before node cues
      await this.registryInit.initializeNodeCueLoader()
      await applyAllEnabledGroupsFromConfig(this.config, () => this.refreshAudioCueSelection())
    } catch (error) {
      // A restart records its own outcome, but a cold init has nothing above it to do so, so mark
      // the phase here. The renderer reads it to offer a retry instead of leaving the user with a
      // graph that never came up. An abort is a shutdown racing init, not a fault, so it is left
      // to the shutdown to own the phase.
      if (!(error instanceof LifecycleAbortedError)) {
        this.isInitialized = false
        this.lifecycle.setPhase('failed')
      }
      throw error
    }

    // Applied on every init path (cold start, restart reinit, retry after a failure) so a graph
    // that comes up late is wired the same as one that came up first time. The callback is what
    // lets SenderManager clear its error state when senders are re-enabled, and it has to be
    // re-attached because a restart can hand the lifecycle a fresh SenderManager. Both setters
    // are idempotent.
    this.senderLifecycle.setSenderErrorTrackingCallback(clearSenderErrorTracking)
    this.senderLifecycle.setOnWireSenderStarted((wireId) =>
      this.getDmxPublisher()?.onWireSenderStarted(wireId),
    )
    const brightnessConfig = this.config.getPreference('brightness')
    if (brightnessConfig) {
      setGlobalBrightnessConfig(brightnessConfig)
    }

    this.isInitialized = true
    // Every path that brings the graph up ends here: cold start, restart reinit and Retry.
    settleGraphUp(this.lifecycle, this.consoleMode, faultMark)
    if (!this.lifecycle.isFaulted()) {
      this.accessoryOutput.setHeld(false)
      this.faultHold.setHeld(false)
    }
  }

  /**
   * Stop the currently running test effect. Both domain runners are stopped; the idle one
   * early-returns, so this is a safe no-op for whichever domain isn't running.
   */
  public async stopTestEffect(): Promise<void> {
    await this.testEffectRunner.stopTestEffect()
    await this.rb3TestEffectRunner.stopTestEffect()
  }

  /**
   * Stop every simulation participant. Each path that brings an input up runs this as its last step
   * before the input takes the rig chains, and so do console entry and the fault response.
   */
  public preemptSimulation(): Promise<void> {
    return this.simulations.stopAll()
  }

  /** Runs a simulation request on the lifecycle queue. Refused once a shutdown has begun. */
  public runSimulation<T>(request: () => Promise<T>): Promise<T> {
    return this.lifecycle.runQueuedChange('Simulation', request)
  }

  /**
   * Enable YARG listener. Runs on the shared lifecycle queue with the other toggles and controller
   * restarts, so enable/disable cannot interleave with each other or with teardown/reinit, and
   * additionally yields to any in-flight shutdown.
   */
  public enableYarg(): Promise<IpcSuccessResult | IpcErrorResult> {
    return this.lifecycle.runQueuedEnable(async () => {
      await this.listenerLifecycle.audio.disableAudio()
      await this.preemptSimulation()
      return this.listenerLifecycle.yargRb3.enableYarg(this.isInitialized, () => this.init())
    })
  }

  /** Disable YARG listener. */
  public async disableYarg(): Promise<void> {
    await this.lifecycle.runQueuedOp(async () => {
      await this.listenerLifecycle.yargRb3.disableYarg()
    })
  }

  /** Enable Rb3 listener. */
  public enableRb3(): Promise<IpcSuccessResult | IpcErrorResult> {
    return this.lifecycle.runQueuedEnable(async () => {
      await this.listenerLifecycle.audio.disableAudio()
      await this.preemptSimulation()
      return this.listenerLifecycle.yargRb3.enableRb3(this.isInitialized, () => this.init())
    })
  }

  /** Disable Rb3 listener. */
  public async disableRb3(): Promise<void> {
    await this.lifecycle.runQueuedOp(async () => {
      await this.listenerLifecycle.yargRb3.disableRb3()
    })
  }

  /**
   * Shutdown all controllers and systems.
   * Idempotent via the lifecycle's exclusive-shutdown operation: subsequent calls share the
   * in-flight attempt (or resolve immediately when teardown has already completed), a teardown
   * rejection stays retryable, and the terminal 'stopped' transition follows a successful
   * teardown. The operation runs off the lifecycle queue; queued toggles await it through
   * `awaitShutdownWork`, so draining the queue here would deadlock.
   */
  public async shutdown(): Promise<void> {
    return this.lifecycle.runExclusiveShutdown(() =>
      runControllerShutdown({
        lifecycle: this.lifecycle,
        graph: this.graph,
        listenerLifecycle: this.listenerLifecycle,
        senderLifecycle: this.senderLifecycle,
        setInitialized: (value) => {
          this.isInitialized = value
        },
        teardownListeners: () => [...this.onControllerRestartListeners],
      }),
    )
  }

  // Getters for controllers
  public getConfig(): ConfigurationManager {
    return this.config
  }

  public getDmxLightManager(): DmxLightManager | null {
    return this.graph.getDmxLightManager()
  }

  public getLightingController(): ILightingController | null {
    return this.graph.getEffectsController()
  }

  public getSenderManager(): SenderManager {
    return this.senderLifecycle.getSenderManager()
  }

  /**
   * Runs a sender op on the lifecycle queue, against the sender manager a restart ahead leaves. Once
   * a shutdown has begun the op is refused, since the shutdown stops every sender.
   */
  public runSenderOp<T>(op: (senders: SenderManager) => Promise<T>): Promise<T> {
    return this.lifecycle.runQueuedChange('Sender change', () => op(this.getSenderManager()))
  }

  /** The sender lifecycle surface (status, error tracking, restore). */
  public getSenderLifecycle(): SenderLifecycleController {
    return this.senderLifecycle
  }

  /** The listener lifecycle surface: `yargRb3` for the net listeners, `audio` for audio. */
  public getListenerLifecycle(): ListenerLifecycleController {
    return this.listenerLifecycle
  }

  /** The DMX console surface (channel edits, manual buffers, console callbacks). */
  public getConsoleModeController(): ConsoleModeController {
    return this.consoleMode
  }

  /** The domain's test-effect runner, for simulation IPC. Stop both via stopTestEffect. */
  public getTestEffectRunner(domain: NetCueMode): TestEffectRunner {
    return domain === 'rb3' ? this.rb3TestEffectRunner : this.testEffectRunner
  }

  /** True when the senders handled it. Any error but a network send holds the graph failed. */
  public handleUncaughtException(error: unknown): boolean {
    const handled = this.senderLifecycle.handleUncaughtException(error, () => this.isInitialized)
    if (!handled) void holdFailedAfterFault(error, this.lifecycle, this)
    return handled
  }

  /** Register a callback run during restart teardown. Returns an unregister function. */
  public addOnControllerRestart(callback: () => void): () => void {
    this.onControllerRestartListeners.push(callback)
    return () => {
      const i = this.onControllerRestartListeners.indexOf(callback)
      if (i !== -1) {
        this.onControllerRestartListeners.splice(i, 1)
      }
    }
  }

  /** Adds a simulation every input stops before it takes the rig chains. Returns its removal. */
  public addSimulationParticipant(participant: SimulationParticipant): () => void {
    return this.simulations.add(participant)
  }

  public getCueHandler(): CueHandler | null {
    return this.graph.getCueHandler()
  }

  public getRb3CueHandler(): CueHandler | null {
    return this.graph.getRb3CueHandler()
  }

  /**
   * Returns the listener / processor fanout. Exposed so simulation IPC handlers and the
   * test-effect runner can dispatch events to every active rig's handler without going
   * through `getCueHandler()` (which only returns the primary chain's handler).
   */
  public getChainFanout(): ChainFanout {
    return this.chainFanout
  }

  /** The Cue-Simulation motion-cue state holder (reset on restart). */
  public getMotionCueSimulator(): MotionCueSimulator {
    return this.motionCueSimulator
  }

  /** Gives every rig chain a cue handler for `domain`, see the graph's method of the same name. */
  public ensureChainsHaveHandlersForSimulation(domain: NetCueMode): void {
    this.graph.ensureChainsHaveHandlersForSimulation(domain)
  }

  public getNodeCueLoader(): NodeCueLoader | null {
    return this.graph.getNodeCueLoader()
  }

  public getEffectLoader(): EffectLoader | null {
    return this.graph.getEffectLoader()
  }

  public getProcessorManager(): ProcessorManager | null {
    return this.listenerLifecycle.yargRb3.getProcessorManager()
  }

  public getDmxPublisher(): DmxPublisher | null {
    return this.graph.getDmxPublisher()
  }

  /** The venue post-processing stage, for callers driving or reporting the effect. */
  public getVenueFrameProcessor(): VenueFrameProcessor {
    return this.venueFrameProcessor
  }

  public getMasterOutput(): MasterOutputState {
    return this.masterOutput
  }

  public getIsInitialized(): boolean {
    return this.isInitialized
  }

  public flushValidationErrors(): CueFileLoadReport[] {
    const errors = this.pendingValidationErrors
    this.pendingValidationErrors = []
    return errors
  }

  public getIsYargEnabled(): boolean {
    return this.listenerLifecycle.yargRb3.getIsYargEnabled()
  }

  public getIsRb3Enabled(): boolean {
    return this.listenerLifecycle.yargRb3.getIsRb3Enabled()
  }

  /** Applies a saved accessory list to the running output, which the triggers follow. */
  public setAccessories(accessories: readonly DmxAccessory[]): void {
    this.accessoryOutput.setAccessories(accessories)
  }

  public getAccessoryRuntime(): AccessoryRuntime {
    return this.accessoryRuntime
  }

  public getAccessoryOutput(): AccessoryOutputState {
    return this.accessoryOutput
  }

  public getFaultHold(): OutputFaultHold {
    return this.faultHold
  }

  /**
   * Restart controllers to pick up configuration changes
   * This shuts down existing controllers and reinitializes them
   */
  public async restartControllers(): Promise<void> {
    // A restart is a peer on the lifecycle queue with the listener toggles, so teardown never runs
    // while a toggle is mid-flight (and vice versa). The shared-restart operation dedupes
    // overlapping calls and gates the off-queue audio toggles.
    return this.lifecycle.runSharedRestart(() => this.runRestartControllers())
  }

  private async runRestartControllers(): Promise<void> {
    return runControllerRestart({
      lifecycle: this.lifecycle,
      graph: this.graph,
      listenerLifecycle: this.listenerLifecycle,
      senderLifecycle: this.senderLifecycle,
      motionCueSimulator: this.motionCueSimulator,
      init: () => this.init(),
      isInitialized: () => this.isInitialized,
      setInitialized: (value) => {
        this.isInitialized = value
      },
      stopSimulations: () => this.preemptSimulation(),
      restartTeardownListeners: () => [...(this.onControllerRestartListeners ?? [])],
      keepSendersForRetry: (senders) => {
        this.sendersKeptForRetry = senders
      },
      takeSendersKeptForRetry: () => this.takeSendersKeptForRetry(),
    })
  }

  private takeSendersKeptForRetry(): OutputSenderStateSnapshot | null {
    const senders = this.sendersKeptForRetry
    this.sendersKeptForRetry = null
    return senders
  }

  /**
   * Brings the controllers back after a failure. A graph that is up gets the full restart, which
   * picks up a configuration the user repaired in the meantime. One that is down is built once a
   * fault response stopping the inputs is done, and turns back on the outputs a failed restart
   * left off, announced as a restart.
   */
  public async retryInit(): Promise<void> {
    if (this.isInitialized) {
      await this.restartControllers()
      return
    }
    await this.init({ afterFaultResponse: true })
    await this.lifecycle.runQueuedChange('Output restore', async () => {
      const senders = this.isInitialized ? this.sendersKeptForRetry : null
      if (!senders) return
      // Kept until the restore lands, so a restore that throws leaves them for the next attempt.
      await this.senderLifecycle.restoreRunningSenders(senders)
      this.sendersKeptForRetry = null
      sendToAllWindows(RENDERER_RECEIVE.CONTROLLERS_RESTARTED, undefined)
    })
  }

  /** Enable audio listener and processor. A refused start answers as a failure. */
  public enableAudio(): Promise<IpcSuccessResult | IpcErrorResult> {
    return this.lifecycle.runQueuedEnable(async () => {
      await this.listenerLifecycle.yargRb3.disableYarg()
      await this.listenerLifecycle.yargRb3.disableRb3()
      await this.preemptSimulation()
      return this.listenerLifecycle.audio.enableAudio(this.isInitialized, () => this.init())
    })
  }

  /** Disable audio processing. */
  public async disableAudio(): Promise<void> {
    await this.lifecycle.runQueuedOp(() => this.listenerLifecycle.audio.disableAudio())
  }

  /** Refresh active audio cue selection when enabled groups change. */
  public refreshAudioCueSelection(): void {
    this.listenerLifecycle.audio.refreshAudioCueSelection()
  }

  /**
   * Re-validate RB3 cue mode's rotating primary group after the enabled RB3 groups change, so a
   * group the user just disabled stops being forced. No-op unless RB3 cue mode is running.
   */
  public refreshRb3CueSelection(): void {
    this.listenerLifecycle.yargRb3.getProcessorManager()?.refreshRb3PrimaryGroup()
  }

  /** Bring a running RB3 session onto the saved processing mode, as one queued op. */
  public async applyRb3ProcessingMode(): Promise<void> {
    await cycleRb3OntoSavedMode(this.listenerLifecycle.yargRb3, {
      lifecycle: this.lifecycle,
      config: this.config,
      isInitialized: () => this.isInitialized,
      init: () => this.init(),
      stopSimulations: () => this.preemptSimulation(),
    })
  }

  /**
   * Get audio enabled state
   */
  public getIsAudioEnabled(): boolean {
    return this.listenerLifecycle.audio.getIsAudioEnabled()
  }

  /** The input that owns the rig, or null when none runs. */
  public getLiveInput(): LiveInput | null {
    return liveInput({
      yarg: this.getIsYargEnabled(),
      rb3: this.getIsRb3Enabled(),
      audio: this.getIsAudioEnabled(),
    })
  }

  /**
   * Apply the global motion master toggle to every active rig's YARG handler plus the audio
   * processor (audio's fanout is hidden behind `AudioCueProcessor`). Without the chain loop
   * only the primary chain would see the toggle and secondary rigs would keep producing
   * motion output until the next listener restart.
   */
  public setMotionEnabledGlobal(enabled: boolean): void {
    this.graph.setMotionEnabledOnChains(enabled)
    this.listenerLifecycle.audio.setMotionEnabled(enabled)
  }

  /**
   * Update the manual YARG motion cue reference on every active rig's handler so all rigs
   * pick up the new reference together. Only the primary chain emits the renderer
   * broadcast for the change (see Phase 4 dedup); the secondary chains apply silently.
   */
  public setActiveYargMotionCueRef(ref: MotionCueRef | null): void {
    this.graph.setManualMotionRefOnChains('yarg', ref)
  }

  /**
   * Update the manual RB3 motion cue reference on every active rig's RB3 handler so all rigs
   * pick up the new reference together.
   */
  public setActiveRb3MotionCueRef(ref: MotionCueRef | null): void {
    this.graph.setManualMotionRefOnChains('rb3', ref)
  }

  public async enableConsoleMode(rigId: string): Promise<IpcSuccessResult | IpcErrorResult> {
    return enterConsoleMode(this.lifecycle, this.consoleMode, rigId, () => this.init())
  }

  public async disableConsoleMode(): Promise<
    { success: true } | { success: false; error: string }
  > {
    return leaveConsoleMode(this.lifecycle, this.consoleMode)
  }
}

export type { OutputSenderStateSnapshot } from './SenderLifecycleController'
