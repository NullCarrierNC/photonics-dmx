import { EventEmitter } from 'node:events'
import type { IpcMain } from 'electron'
import { ChainFanout } from '../../../photonics-dmx/controllers/ChainFanout'
import type { RigChain } from '../../../photonics-dmx/controllers/RigChain'
import { MotionCueSimulator } from '../../controllers/MotionCueSimulator'
import type { SimulationHost } from '../../ipc/simulation-handlers'
import { rendererEvent } from './rendererEvent'

type InvokeHandler = (event: unknown, ...args: unknown[]) => unknown

let nextPageId = 1

/** A page's web contents, which emits what Electron's does as the page goes. */
export function fakePage(): EventEmitter & { id: number } {
  return Object.assign(new EventEmitter(), { id: nextPageId++ })
}

/**
 * An ipcMain that keeps the invoke handlers registered on it, and calls one by channel with an
 * event from a Photonics page carrying `eventFields`. `page` is the sender's web contents, and
 * `invokeFrom` calls a handler from another page.
 */
export function fakeIpcMain(eventFields: object = {}): {
  ipcMain: IpcMain
  page: EventEmitter & { id: number }
  invoke: (channel: string, ...args: unknown[]) => Promise<unknown>
  invokeFrom: (page: EventEmitter, channel: string, ...args: unknown[]) => Promise<unknown>
} {
  const handlers = new Map<string, InvokeHandler>()
  const registrar = {
    handle: (channel: string, handler: InvokeHandler) => {
      handlers.set(channel, handler)
    },
    on: () => {},
  }
  const page = fakePage()
  const invokeFrom = async (sender: EventEmitter, channel: string, ...args: unknown[]) =>
    handlers.get(channel)!(rendererEvent({ sender, ...eventFields }), ...args)
  return {
    ipcMain: registrar as unknown as IpcMain,
    page,
    invoke: (channel, ...args) => invokeFrom(page, channel, ...args),
    invokeFrom,
  }
}

/** One rig chain whose sequencer counts the beats it is told about. */
export function oneChain(counts: { beats: number } = { beats: 0 }): ChainFanout {
  const fanout = new ChainFanout()
  fanout.setChains([
    {
      rigId: 'A',
      isPrimary: true,
      sequencer: {
        blackout: async (_durationMs: number) => {},
        onBeat: () => {
          counts.beats++
        },
        onKeyframe: () => {},
        onMeasure: () => {},
        schedulePanTiltClear: () => {},
        cancelPanTiltClear: () => {},
      },
      cueHandlers: { yarg: null, rb3: null },
    } as RigChain,
  ])
  return fanout
}

/**
 * A simulation host with the graph up, every input off and the lifecycle running, whose
 * simulation requests run at once. `overrides` replaces any member.
 */
export function simulationHost(overrides: Partial<SimulationHost> = {}): SimulationHost {
  const fanout = new ChainFanout()
  return {
    getMotionCueSimulator: () => new MotionCueSimulator({ getChainFanout: () => fanout }),
    addSimulationParticipant: () => () => {},
    addOnControllerRestart: () => () => {},
    preemptSimulation: async () => {},
    runSimulation: (request) => request(),
    getIsRb3Enabled: () => false,
    getIsYargEnabled: () => false,
    getIsAudioEnabled: () => false,
    getLifecyclePhase: () => 'running',
    getIsInitialized: () => true,
    init: async () => {},
    stopTestEffect: async () => {},
    ensureChainsHaveHandlersForSimulation: () => {},
    getChainFanout: () => fanout,
    getConsoleModeController: () => ({ setOnConsoleEnter: () => {} }),
    getVenueFrameProcessor: () => ({
      getVenuePostProcessing: () => 'Default',
      setVenuePostProcessing: () => {},
    }),
    getTestEffectRunner: () => ({
      startTestEffect: () => {},
      setRb3LedState: () => {},
      setStarPower: () => {},
    }),
    getListenerLifecycle: () => ({ yargRb3: { getRb3Mode: () => 'none' } }),
    getSenderLifecycle: () => ({
      getOutputSenderStatus: () => ({
        sacn: false,
        artnet: false,
        enttecpro: false,
        opendmx: false,
        ipc: false,
      }),
      getSendersNotReachingNetwork: () => ({}),
    }),
    ...overrides,
  }
}
