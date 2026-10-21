import { jest } from '@jest/globals'
import { ControllerLifecycle } from '../../controllers/ControllerLifecycle'
import { ControllerManager } from '../../controllers/ControllerManager'
import type { ControllerGraph } from '../../controllers/ControllerGraph'
import type { SenderLifecycleController } from '../../controllers/SenderLifecycleController'
import type { TestEffectRunner } from '../../controllers/TestEffectRunner'
import type { MotionCueSimulator } from '../../controllers/MotionCueSimulator'
import type { ConfigurationManager } from '../../../services/configuration/ConfigurationManager'
import type { LifecyclePhase } from '../../../shared/ipcTypes'
import type { WireSenderId } from '../../../photonics-dmx/types'

/**
 * A lifecycle already sitting in `phase`, for a manager built by {@link stubbedManager} or a suite
 * that drives the lifecycle alone. Phase broadcasts go nowhere, so no renderer stub is needed.
 */
export function lifecycleAt(phase: LifecyclePhase): ControllerLifecycle {
  const lifecycle = new ControllerLifecycle(() => {})
  lifecycle.setPhase(phase)
  return lifecycle
}

/**
 * A lifecycle whose operation queue is occupied until `barrier` settles, so a test can observe what
 * a caller does while another lifecycle op holds the queue.
 */
export function lifecycleBlockedOn(
  barrier: Promise<void>,
  phase: LifecyclePhase = 'running',
): ControllerLifecycle {
  const lifecycle = lifecycleAt(phase)
  void lifecycle.runOp(() => barrier)
  return lifecycle
}

/**
 * A lifecycle with a shutdown in flight until `barrier` settles, so a test can observe how a
 * caller yields to (or aborts against) an ongoing shutdown.
 */
export function lifecycleShuttingDownOn(
  barrier: Promise<void>,
  phase: LifecyclePhase = 'shuttingDown',
): ControllerLifecycle {
  const lifecycle = lifecycleAt(phase)
  lifecycle.runExclusiveShutdown(() => barrier).catch(() => {})
  return lifecycle
}

/** Listener controllers that report everything off and toggle as resolved no-op mocks. */
export function listenerStub() {
  return {
    yargRb3: {
      getIsYargEnabled: jest.fn().mockReturnValue(false),
      getIsRb3Enabled: jest.fn().mockReturnValue(false),
      getRb3Mode: jest.fn().mockReturnValue('none'),
      disableYarg: jest.fn().mockImplementation(() => Promise.resolve()),
      disableRb3: jest.fn().mockImplementation(() => Promise.resolve()),
      enableYarg: jest.fn().mockImplementation(() => Promise.resolve({ success: true })),
      enableRb3: jest.fn().mockImplementation(() => Promise.resolve({ success: true })),
    },
    audio: {
      getIsAudioEnabled: jest.fn().mockReturnValue(false),
      disableAudio: jest.fn().mockImplementation(() => Promise.resolve()),
      enableAudio: jest.fn().mockImplementation(() => Promise.resolve({ success: true })),
      refreshAudioCueSelection: jest.fn(),
    },
  }
}

/**
 * A graph whose build/teardown steps are observable no-op mocks, handing out `publisher` as its
 * DMX publisher.
 */
export function restartGraph(publisher: unknown = null): ControllerGraph {
  return {
    disposeChainsForRestart: jest.fn(),
    disposeChainsForShutdown: jest.fn(),
    disposeLoaders: jest.fn().mockImplementation(() => Promise.resolve()),
    shutdownPublisher: jest.fn(),
    shutdownPublisherSafe: jest.fn(),
    shutdownDomainCueHandlerRefs: jest.fn(),
    resetStrobeState: jest.fn(),
    destroyClock: jest.fn(),
    clearBuildRefs: jest.fn(),
    buildChains: jest.fn(),
    buildPrimaryYargHandler: jest.fn(),
    getChains: jest.fn().mockReturnValue([]),
    getDmxPublisher: jest.fn().mockReturnValue(publisher),
  } as unknown as ControllerGraph
}

/** Preferences a manager reads while it wires its collaborators. */
export function stubConfig(prefs: Record<string, unknown> = {}): ConfigurationManager {
  return {
    getPreference: (key: string) => prefs[key],
    getAllPreferences: () => prefs,
    getCueGroupSelectionMode: () => 'withinSong',
    getDmxRig: (id: string) => ({ id }),
    getActiveRigs: () => [],
    getAccessories: () => [],
  } as unknown as ConfigurationManager
}

/** The sender surface a restart snapshots, resets and restores, and a shutdown stops. */
export function senderLifecycleStub() {
  return {
    getActiveOutputSenderSnapshotIfAny: jest.fn().mockReturnValue(null),
    resetSenderForControllerRestart: jest.fn(async () => {}),
    restoreRunningSenders: jest.fn(async (_snapshot: unknown) => {}),
    shutdownSenderOnAppExit: jest.fn(async () => {}),
    getSenderManager: jest.fn(),
    ensureSenderManager: jest.fn(),
    setSenderErrorTrackingCallback: jest.fn(),
    setOnWireSenderStarted: jest.fn((_callback: (wireId: WireSenderId) => void) => {}),
    handleUncaughtException: jest.fn((_error: unknown, _isInitialized: () => boolean) => false),
  }
}

/** The console surface a graph build reads and hands back to. */
export function consoleModeStub() {
  return {
    getConsoleRestore: jest.fn().mockReturnValue(null),
    isConsoleActive: jest.fn().mockReturnValue(false),
    onControllersReinitializedWhileConsoleOpen: jest.fn(),
    trackEntry: <T>(entry: () => Promise<T>): Promise<T> => entry(),
  }
}

export interface StubbedManagerOptions {
  lifecycle?: ControllerLifecycle
  graph?: ControllerGraph
  /** Let the manager build its own graph, over the senders' `getSenderManager`. */
  ownGraph?: boolean
  listeners?: ReturnType<typeof listenerStub>
  senders?: ReturnType<typeof senderLifecycleStub>
  /** A real sender lifecycle in place of the `senders` stub, for suites that drive real senders. */
  senderLifecycle?: SenderLifecycleController
  consoleMode?: ReturnType<typeof consoleModeStub>
  /** Let the manager build its own console controller over the stub listeners. */
  ownConsoleMode?: boolean
  /** The YARG test-effect runner, when a suite drives a real one or watches its stops. */
  testEffectRunner?: Pick<TestEffectRunner, 'cancel' | 'stopTestEffect'>
  /** The motion simulator, when a suite stops a real one. */
  motionCueSimulator?: MotionCueSimulator
  /**
   * Stands in for the graph build. Brings the lifecycle to running unless a suite says otherwise.
   */
  init?: (lifecycle: ControllerLifecycle) => Promise<void>
  /** The preferences the manager reads, when a suite needs particular ones. */
  config?: ConfigurationManager
  /** False for a manager whose graph never came up. */
  initialized?: boolean
  /** The registry loaders and `config` for the manager's own graph build over the stubs. */
  ownInit?: { registryInit: Record<string, unknown>; config: ConfigurationManager }
}

export interface StubbedManager {
  manager: ControllerManager
  lifecycle: ControllerLifecycle
  graph: ControllerGraph
  listeners: ReturnType<typeof listenerStub>
  senders: ReturnType<typeof senderLifecycleStub>
  consoleMode: ReturnType<typeof consoleModeStub>
  init: jest.Mock<(lifecycle: ControllerLifecycle) => Promise<void>>
}

/**
 * A ControllerManager built through its dependencies, with stub collaborators and graph, for
 * suites that drive a restart, a shutdown or a toggle. It starts initialized, as a running app is.
 */
export function stubbedManager(options: StubbedManagerOptions = {}): StubbedManager {
  const lifecycle = options.lifecycle ?? lifecycleAt('running')
  const stubGraph = options.ownGraph ? undefined : options.graph ?? restartGraph()
  const listeners = options.listeners ?? listenerStub()
  const senders = options.senders ?? senderLifecycleStub()
  const consoleMode = options.consoleMode ?? consoleModeStub()
  const testEffects = () => ({ cancel: jest.fn(), stopTestEffect: jest.fn(async () => {}) })
  const manager = new ControllerManager({
    config: options.config ?? options.ownInit?.config ?? stubConfig(),
    lifecycle,
    graph: stubGraph,
    collaborators: {
      listenerLifecycle: listeners,
      senderLifecycle: options.senderLifecycle ?? senders,
      ...(options.ownConsoleMode ? {} : { consoleMode }),
      motionCueSimulator: options.motionCueSimulator ?? { reset: jest.fn() },
      testEffectRunner: options.testEffectRunner ?? testEffects(),
      rb3TestEffectRunner: testEffects(),
      registryInit: options.ownInit?.registryInit ?? {},
    } as never,
  })
  const init = jest.fn(
    options.init ??
      (async (current: ControllerLifecycle) => {
        current.setPhase('running')
      }),
  )
  const internals = manager as unknown as {
    isInitialized: boolean
    init: () => Promise<void>
    graph: ControllerGraph
  }
  internals.isInitialized = options.initialized ?? true
  if (!options.ownInit) {
    internals.init = async () => {
      await init(lifecycle)
      internals.isInitialized = true
    }
  }
  return { manager, lifecycle, graph: internals.graph, listeners, senders, consoleMode, init }
}
