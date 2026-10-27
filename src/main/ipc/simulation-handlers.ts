import { handleInvoke } from './handleInvoke'
import type { IpcMain, WebContents } from 'electron'
import type { ControllerManager } from '../controllers/ControllerManager'
import type { ConsoleModeController } from '../controllers/ConsoleModeController'
import { LifecycleAbortedError } from '../controllers/ControllerLifecycle'
import {
  SIMULATION_UNAVAILABLE,
  chainsHeldRefusal,
  hostLiveInput,
  simulationRefusal,
  type SimulationRefusal,
} from './simulationRefusal'
import type { TestEffectRunner } from '../controllers/TestEffectRunner'
import type { ListenerCoordinator } from '../controllers/ListenerCoordinator'
import type { SenderLifecycleController } from '../controllers/SenderLifecycleController'
import type { VenueFrameProcessor } from '../../photonics-dmx/controllers/VenueFrameProcessor'
import type { NetCueMode } from '../../photonics-dmx/cues/types/nodeCueTypes'
import { CueRegistry } from '../../photonics-dmx/cues/registries/CueRegistry'
import { getCueRegistry } from '../../photonics-dmx/cues/registries/cueRegistries'
import {
  CueType,
  DrumNoteType,
  InstrumentNoteType,
  STAR_POWER_PLAYERS,
  isStarPowerActive,
  type CueData,
} from '../../photonics-dmx/cues/types/cueTypes'
import {
  NO_STAR_POWER,
  starPowerFields,
  withPlayerStarPower,
  type StarPowerPlayers,
} from '../../photonics-dmx/sim/starPowerFrame'
import { AudioCueRegistry } from '../../photonics-dmx/cues/registries/AudioCueRegistry'
import { isPostProcessingState } from '../../photonics-dmx/helpers/venuePostProcessing'
import { sendToAllWindows } from '../utils/windowUtils'
import { onRendererGone } from '../utils/rendererGone'
import { ipcError } from './ipcResult'
import { createMockAudioCueData, createMockCueData, type MockCueDataOptions } from './mockCueData'
import { sendMotionSimCleared, sendMotionSimStarted } from './motionSimulationEvents'
import { LIGHT, RENDERER_RECEIVE } from '../../shared/ipcChannels'
import { createLogger } from '../../shared/logger'
import {
  isNonEmptyString,
  isPlainObject,
  validateInstrumentNotePayload,
  validateSimulationContextPayload,
  validateStarPowerPayload,
  validateTestEffectPayload,
} from './inputValidation'
import type { MotionRuntimeDomain } from '../../shared/ipc/common'
import type { ChainFanout } from '../controllers/ChainFanout'
import type { ILightingController } from '../../photonics-dmx/controllers/sequencer/interfaces'
import type { DmxLightManager } from '../../photonics-dmx/controllers/DmxLightManager'
const log = createLogger('simulation-handlers')

/** A motion cue the simulator can start on a rig chain, whichever platform it belongs to. */
interface SimulatedMotionCue<TData> {
  execute(
    data: TData,
    sequencer: ILightingController,
    lights: DmxLightManager,
  ): void | Promise<void>
}

/**
 * The motion-cue simulation state now lives in a ControllerManager-owned {@link MotionCueSimulator}
 * so it is reset when the controller graph is rebuilt (each cue is still executed once per active rig
 * chain so secondary rigs see the same motion at the same time).
 */

/** What the simulation handlers reach on the controller manager. */
export type SimulationHost = Pick<
  ControllerManager,
  | 'getMotionCueSimulator'
  | 'addSimulationParticipant'
  | 'addOnControllerRestart'
  | 'preemptSimulation'
  | 'runSimulation'
  | 'getIsRb3Enabled'
  | 'getIsYargEnabled'
  | 'getIsAudioEnabled'
  | 'getLifecyclePhase'
  | 'getIsInitialized'
  | 'init'
  | 'stopTestEffect'
  | 'ensureChainsHaveHandlersForSimulation'
  | 'getChainFanout'
> & {
  getConsoleModeController(): Pick<ConsoleModeController, 'setOnConsoleEnter'>
  getVenueFrameProcessor(): Pick<
    VenueFrameProcessor,
    'getVenuePostProcessing' | 'setVenuePostProcessing'
  >
  getTestEffectRunner(
    domain: NetCueMode,
  ): Pick<TestEffectRunner, 'startTestEffect' | 'setRb3LedState' | 'setStarPower'>
  getListenerLifecycle(): { yargRb3: Pick<ListenerCoordinator, 'getRb3Mode'> }
  getSenderLifecycle(): Pick<SenderLifecycleController, 'getOutputSenderStatus'>
}

/** The simulations the Cue Simulation page starts and stops on their own. */
type SimulationKind = 'testEffect' | 'motion' | 'venueLook'

/**
 * Set up simulation and test-effect IPC handlers (beat/keyframe/measure/instrument, test effects, system status, audio cues).
 */
export function setupSimulationHandlers(ipcMain: IpcMain, controllerManager: SimulationHost): void {
  const sim = controllerManager.getMotionCueSimulator()

  const stopMotionSimAndNotify = (): void => {
    sendMotionSimCleared(sim.stop())
  }

  // The console takes the wire, so its entry stops every simulation as an input's enable does.
  controllerManager
    .getConsoleModeController()
    .setOnConsoleEnter(() => controllerManager.preemptSimulation())
  // Enabling an input hands it the rig chains. Stop any running simulation with the same teardown,
  // so the renderer's motion-sim state clears too.
  controllerManager.addSimulationParticipant({
    name: 'motion simulation',
    stop: stopMotionSimAndNotify,
  })
  // A restart rebuilds the chains the simulation drove, so it ends and the renderer is told.
  controllerManager.addOnControllerRestart(() => {
    sendMotionSimCleared(sim.clearActive())
  })

  // The players' star power the page has switched on, and whether any was on at the last switch,
  // which decides whether the next switch dispatches star power as the YARG listener does.
  let starPowerPlayers: StarPowerPlayers = NO_STAR_POWER
  let starPowerWasActive = false

  // A simulated beat, keyframe, measure, note or star power gives every chain a YARG handler and can
  // leave a cue running on it. Its stop switches every player's star power off, ends that cue, drops
  // the handlers and blacks the chains out.
  let simulatedCueOnChains = false
  const stopSimulatedCue = async (): Promise<void> => {
    starPowerPlayers = NO_STAR_POWER
    starPowerWasActive = false
    if (!simulatedCueOnChains) return
    simulatedCueOnChains = false
    const fanout = controllerManager.getChainFanout()
    fanout.stopActiveCue('yarg')
    fanout.dropCueHandlers('yarg')
    await fanout.blackout(0)
  }
  controllerManager.addSimulationParticipant({ name: 'simulated cue', stop: stopSimulatedCue })

  // A post-processing look the page applies belongs to the simulation. An input taking the rig,
  // or the page that applied it going, returns the venue stage to Default for the input to set.
  let venueLookSimulated = false
  const releaseVenueLook = (): void => {
    if (!venueLookSimulated) return
    venueLookSimulated = false
    controllerManager.getVenueFrameProcessor().setVenuePostProcessing('Default')
  }
  controllerManager.addSimulationParticipant({
    name: 'simulated venue look',
    stop: releaseVenueLook,
  })
  // A restart disposes the chains and their handlers, so no simulated cue is left to stop.
  controllerManager.addOnControllerRestart(() => {
    simulatedCueOnChains = false
    starPowerPlayers = NO_STAR_POWER
    starPowerWasActive = false
  })

  /**
   * Every chain with a YARG handler for a simulated dispatch, which {@link stopSimulatedCue} drops.
   */
  const chainsForSimulatedCue = (): ChainFanout => {
    controllerManager.ensureChainsHaveHandlersForSimulation('yarg')
    simulatedCueOnChains = true
    return controllerManager.getChainFanout()
  }

  // Every simulated frame reports the venue effect output is actually getting, the same way a real
  // YARG frame does. The publisher holds it, so the preview cannot disagree with the lights.
  const simCueData = (options: MockCueDataOptions = {}): CueData =>
    createMockCueData({
      postProcessing: controllerManager.getVenueFrameProcessor().getVenuePostProcessing(),
      ...options,
    })

  // A stop runs at once while a start waits its turn on the lifecycle queue, so the stops of each
  // simulation are counted, and a start abandons once a stop of its kind arrives after it asked.
  const stops: Record<SimulationKind, number> = { testEffect: 0, motion: 0, venueLook: 0 }
  const stoppedBeforeStart: SimulationRefusal = {
    success: false,
    error: 'The simulation was stopped before it started.',
  }

  /** Stop Test Cue, which ends a test effect and any simulated cue left on the chains. */
  const stopTestCue = async (): Promise<boolean> => {
    stops.testEffect++
    try {
      await controllerManager.stopTestEffect()
      await stopSimulatedCue()
      return true
    } catch (error) {
      log.error('Error stopping test effect:', error)
      return false
    }
  }
  // The stop ends the simulator's own cues at any time, and homes the heads only while the chains
  // are the simulation's to touch.
  const stopMotion = async (): Promise<void> => {
    stops.motion++
    if (chainsHeldRefusal(controllerManager)) sendMotionSimCleared(sim.clearActive())
    else stopMotionSimAndNotify()
  }
  const stopVenueLook = async (): Promise<void> => {
    stops.venueLook++
    releaseVenueLook()
  }
  const stopsOf: Record<SimulationKind, () => Promise<unknown>> = {
    testEffect: stopTestCue,
    motion: stopMotion,
    venueLook: stopVenueLook,
  }

  // Each simulation stops with the page that last asked to start it, as no other page knows it
  // runs. Its own stop releases the page.
  const startedBy: Record<SimulationKind, { page: WebContents; release: () => void } | null> = {
    testEffect: null,
    motion: null,
    venueLook: null,
  }
  const releasePage = (kind: SimulationKind): void => {
    startedBy[kind]?.release()
    startedBy[kind] = null
  }
  const bindToPage = (kind: SimulationKind, page: WebContents): void => {
    if (startedBy[kind]?.page === page) return
    releasePage(kind)
    const release = onRendererGone(page, (reason) => {
      startedBy[kind] = null
      log.info(`Stopping the ${kind} simulation: the page that started it ${reason}`)
      stopsOf[kind]().catch((error: unknown) => log.error(`Error stopping ${kind}:`, error))
    })
    startedBy[kind] = { page, release }
  }

  /**
   * Runs a simulation request on the lifecycle queue, answering `refused` when the refusal holds
   * as it arrives or once its turn comes, or a shutdown begins while it waits. The request reads
   * the refusal again through `refusalNow` after any await of its own. A start passes its `kind`,
   * and a stop of that kind refuses it from then on.
   */
  const runSimulation = async <T, R>(
    refused: (refusal: SimulationRefusal) => R,
    request: (refusalNow: () => SimulationRefusal | null) => Promise<T | R>,
    kind?: SimulationKind,
  ): Promise<T | R> => {
    const stopsAtRequest = kind ? stops[kind] : 0
    const refusalNow = (): SimulationRefusal | null =>
      kind && stops[kind] !== stopsAtRequest
        ? stoppedBeforeStart
        : simulationRefusal(controllerManager)
    const early = simulationRefusal(controllerManager)
    if (early) return refused(early)
    try {
      return await controllerManager.runSimulation(async () => {
        const refusal = refusalNow()
        return refusal ? refused(refusal) : request(refusalNow)
      })
    } catch (error) {
      if (error instanceof LifecycleAbortedError) return refused(SIMULATION_UNAVAILABLE)
      throw error
    }
  }
  /** Runs a simulated cue, which Stop Test Cue overtaking it abandons as it does a test effect. */
  const runSimulatedCue = <T, R>(
    refused: (refusal: SimulationRefusal) => R,
    request: (refusalNow: () => SimulationRefusal | null) => Promise<T | R>,
  ): Promise<T | R> => runSimulation(refused, request, 'testEffect')
  const refusalAnswer = (refusal: SimulationRefusal): SimulationRefusal => refusal
  const refusedFalse = (): boolean => false

  /**
   * Starts a domain's test effect once the graph is up. An init that fails, or a refusal that
   * arises while it runs, is the answer.
   */
  const startTestEffect = (domain: NetCueMode, data: unknown) =>
    runSimulation(
      refusalAnswer,
      async (refusalNow) => {
        const request = validateTestEffectPayload(data)
        if (!request.ok) {
          return { success: false, error: request.error }
        }
        const { effectId, venueSize, bpm, cueGroup } = request.value
        log.info(
          `IPC start-test-effect (${domain}) called with effectId: ${effectId}, venueSize: ${venueSize}, BPM: ${bpm}, cueGroup: ${cueGroup ?? 'none'}`,
        )
        if (!controllerManager.getIsInitialized()) {
          log.info('System not initialized, initializing now before testing effect')
          await controllerManager.init()
          const refused = refusalNow()
          if (refused) return refused
        }
        controllerManager
          .getTestEffectRunner(domain)
          .startTestEffect(effectId, venueSize, bpm, cueGroup)
        return { success: true }
      },
      'testEffect',
    )

  handleInvoke(ipcMain, LIGHT.GET_AUDIO_CUE_GROUPS, log, async () => {
    try {
      const registry = AudioCueRegistry.getInstance()
      return registry.getGroupSummaries()
    } catch (error) {
      log.error('Error getting audio cue groups:', error)
      return []
    }
  })

  handleInvoke(ipcMain, LIGHT.GET_AVAILABLE_AUDIO_CUES, log, async (_, groupId?: unknown) => {
    try {
      const registry = AudioCueRegistry.getInstance()
      const resolvedGroupId = typeof groupId === 'string' ? groupId : undefined
      const targetGroupId =
        resolvedGroupId || registry.getDefaultGroupId() || registry.getEnabledGroups()[0]
      if (!targetGroupId) return []
      return registry.getCueDetails(targetGroupId)
    } catch (error) {
      log.error('Error getting available audio cues:', error)
      return []
    }
  })

  handleInvoke(ipcMain, LIGHT.START_TEST_EFFECT, log, async (event, data: unknown) => {
    bindToPage('testEffect', event.sender)
    try {
      return await startTestEffect('yarg', data)
    } catch (error) {
      log.error('Error starting test effect:', error)
      return ipcError(error)
    }
  })

  // RB3 twin of START_TEST_EFFECT: dispatches the selected RB3 cue through the RB3 chain runtime
  // (own registry / rb3CueHandler slots) rather than the YARG test-effect runner. The runner
  // re-dispatches on an interval so a held strobe re-fires `cue-called` continuously (a single
  // dispatch would flash once). Firing is refused while the live RB3E listener owns the rig chains
  // (same guard as every simulate handler).
  handleInvoke(ipcMain, LIGHT.START_RB3_TEST_EFFECT, log, async (event, data: unknown) => {
    bindToPage('testEffect', event.sender)
    try {
      return await startTestEffect('rb3', data)
    } catch (error) {
      log.error('Error starting RB3 test effect:', error)
      return ipcError(error)
    }
  })

  handleInvoke(ipcMain, LIGHT.SET_RB3_SIM_LED_STATE, log, async (_, data: unknown) => {
    try {
      return await runSimulation(refusalAnswer, async () => {
        // Clamp each bank to a valid 8-bit mask, reading non-numeric input as 0.
        const mask = (v: unknown): number => {
          const n = typeof v === 'number' && Number.isFinite(v) ? Math.floor(v) : 0
          return Math.max(0, Math.min(255, n))
        }
        const banks = isPlainObject(data) ? data : {}
        controllerManager.getTestEffectRunner('rb3').setRb3LedState({
          red: mask(banks.red),
          green: mask(banks.green),
          blue: mask(banks.blue),
          yellow: mask(banks.yellow),
          fog: banks.fog === true,
        })
        return { success: true }
      })
    } catch (error) {
      log.error('Error setting RB3 simulation LED state:', error)
      return ipcError(error)
    }
  })

  handleInvoke(ipcMain, LIGHT.STOP_TEST_EFFECT, log, () => {
    releasePage('testEffect')
    return stopTestCue()
  })

  // Drives the same publisher state the YARG listener feeds, and holds it until the page resets
  // it or the simulation's stop does. Answers false for a throw too, as the renderer reads a
  // boolean.
  handleInvoke(ipcMain, LIGHT.SIMULATE_POST_PROCESSING, log, (event, data: unknown) => {
    bindToPage('venueLook', event.sender)
    return runSimulation(
      refusedFalse,
      async () => {
        if (!controllerManager.getIsInitialized()) return false
        const state = isPlainObject(data) ? data.state : undefined
        if (!isPostProcessingState(state)) {
          log.warn(`Ignoring unknown post-processing state: ${String(state)}`)
          return false
        }
        try {
          controllerManager.getVenueFrameProcessor().setVenuePostProcessing(state)
          venueLookSimulated = state !== 'Default'
          return true
        } catch (error) {
          log.error('Error simulating post-processing:', error)
          return false
        }
      },
      'venueLook',
    )
  })

  /** The timing events the simulate buttons fire, and what each tells the chains. */
  const SIMULATED_TIMING = [
    {
      channel: LIGHT.SIMULATE_BEAT,
      beat: 'Strong',
      keyframe: 'Unknown',
      what: 'beat',
      fire: (fanout) => fanout.onBeat(),
    },
    {
      channel: LIGHT.SIMULATE_KEYFRAME,
      beat: 'Unknown',
      keyframe: 'Next',
      what: 'keyframe',
      fire: (fanout) => fanout.onKeyframe(),
    },
    {
      channel: LIGHT.SIMULATE_MEASURE,
      beat: 'Measure',
      keyframe: 'Unknown',
      what: 'measure',
      fire: (fanout) => fanout.onMeasure(),
    },
  ] as const satisfies ReadonlyArray<
    MockCueDataOptions & { channel: string; what: string; fire: (fanout: ChainFanout) => void }
  >

  for (const timing of SIMULATED_TIMING) {
    handleInvoke(
      ipcMain,
      timing.channel,
      log,
      // Answers true once the event fired and false for anything else, a throw included, since the
      // renderer reads the answer as a boolean.
      (event, data: unknown) => {
        bindToPage('testEffect', event.sender)
        return runSimulatedCue(refusedFalse, async () => {
          if (!controllerManager.getIsInitialized()) return false
          const context = validateSimulationContextPayload(data)
          if (!context.ok) {
            log.warn(`Refusing a simulated ${timing.what}: ${context.error}`)
            return false
          }
          const request = context.value
          try {
            // Make sure every chain has a YARG handler so the fanout `handleCue` actually
            // reaches secondary rigs even when no real network listener has run.
            const fanout = chainsForSimulatedCue()

            const mockCueData = simCueData({
              ...(data !== undefined && {
                venueSize: request.venueSize ?? 'Small',
                bpm: request.bpm ?? 120,
                effectId: request.effectId,
                simulationCueGroup: request.cueGroup,
              }),
              beat: timing.beat,
              keyframe: timing.keyframe,
            })

            if (request.effectId) {
              try {
                await fanout.handleCue(request.effectId, mockCueData)
              } catch (error) {
                log.error(`Error handling cue in simulate ${timing.what}:`, error)
              }
            }
            sendToAllWindows(RENDERER_RECEIVE.CUE_HANDLED, mockCueData)
            await sim.runAll(mockCueData)
            timing.fire(fanout)
            return true
          } catch (error) {
            log.error(`Error simulating a ${timing.what}:`, error)
            return false
          }
        })
      },
    )
  }

  handleInvoke(ipcMain, LIGHT.SIMULATE_INSTRUMENT_NOTE, log, async (event, data: unknown) => {
    bindToPage('testEffect', event.sender)
    try {
      const payload = validateInstrumentNotePayload(data)
      if (!payload.ok) {
        return { success: false, error: payload.error }
      }
      const { instrument, noteType, venueSize = 'Small', bpm = 120, cueGroup } = payload.value
      const effectId = payload.value.effectId
      return await runSimulatedCue(refusalAnswer, async () => {
        if (!controllerManager.getIsInitialized()) {
          return { success: false, error: 'Lighting system not initialized' }
        }
        const fanout = chainsForSimulatedCue()

        const mockCueData = simCueData({
          venueSize,
          bpm,
          effectId: effectId ?? undefined,
          beat: 'Unknown',
          keyframe: 'Unknown',
          simulationCueGroup: cueGroup,
        })
        switch (instrument) {
          case 'guitar': {
            const normalizedNote = String(noteType) as InstrumentNoteType
            mockCueData.guitarNotes = [normalizedNote]
            fanout.handleGuitarNote(normalizedNote, mockCueData)
            break
          }
          case 'bass': {
            const normalizedNote = String(noteType) as InstrumentNoteType
            mockCueData.bassNotes = [normalizedNote]
            fanout.handleBassNote(normalizedNote, mockCueData)
            break
          }
          case 'keys': {
            const normalizedNote = String(noteType) as InstrumentNoteType
            mockCueData.keysNotes = [normalizedNote]
            fanout.handleKeysNote(normalizedNote, mockCueData)
            break
          }
          case 'drums': {
            const normalizedNote = String(noteType) as DrumNoteType
            mockCueData.drumNotes = [normalizedNote]
            fanout.handleDrumNote(normalizedNote, mockCueData)
            break
          }
          default:
            log.warn(`Unknown instrument: ${instrument}`)
            return { success: false, error: `Unknown instrument: ${instrument}` }
        }

        // Run the current test cue with CueData that includes the note so the node graph
        // runs the instrument-event branch (e.g. drum-red).
        if (effectId && cueGroup) {
          await fanout.handleCue(effectId, mockCueData)
        }

        sendToAllWindows(RENDERER_RECEIVE.CUE_HANDLED, mockCueData)
        return { success: true }
      })
    } catch (error) {
      log.error('Error simulating instrument note:', error)
      return ipcError(error)
    }
  })

  // Switches one player's star power on or off. The frame carries every player's star power, the
  // running test cue runs with it, and star power is dispatched as the YARG listener dispatches it:
  // while any player's is on, and once more on the switch that turns the last one off.
  handleInvoke(ipcMain, LIGHT.SIMULATE_STAR_POWER, log, async (event, data: unknown) => {
    bindToPage('testEffect', event.sender)
    try {
      const payload = validateStarPowerPayload(data)
      if (!payload.ok) {
        return { success: false, error: payload.error }
      }
      const {
        player,
        active,
        players: count = STAR_POWER_PLAYERS.length,
        venueSize = 'Small',
        bpm = 120,
        cueGroup,
        effectId,
      } = payload.value
      return await runSimulatedCue(refusalAnswer, async () => {
        if (!controllerManager.getIsInitialized()) {
          return { success: false, error: 'Lighting system not initialized' }
        }
        const fanout = chainsForSimulatedCue()
        // A new count of players stops the overlay, so its next run splits the rig for them.
        if (count !== starPowerPlayers.length) fanout.stopStarPower()
        const players = withPlayerStarPower(starPowerPlayers, player, active, count)
        starPowerPlayers = players
        controllerManager.getTestEffectRunner('yarg').setStarPower(players)

        const mockCueData: CueData = {
          ...simCueData({
            venueSize,
            bpm,
            effectId: effectId ?? undefined,
            beat: 'Unknown',
            keyframe: 'Unknown',
            simulationCueGroup: cueGroup,
          }),
          ...starPowerFields(players),
        }

        if (effectId && cueGroup && effectId !== CueType.StarPower) {
          await fanout.handleCue(effectId, mockCueData)
        }
        const anyActive = isStarPowerActive(mockCueData)
        if (anyActive || starPowerWasActive) {
          await fanout.handleCue(CueType.StarPower, mockCueData)
        }
        starPowerWasActive = anyActive

        sendToAllWindows(RENDERER_RECEIVE.CUE_HANDLED, mockCueData)
        return { success: true }
      })
    } catch (error) {
      log.error('Error simulating star power:', error)
      return ipcError(error)
    }
  })

  /**
   * Starts one motion cue on every rig chain, for any platform: checks the payload, finds the cue
   * in the platform's registry, clears the running simulation and runs the cue once per chain.
   */
  async function startMotionSimulation<TData, TCue extends SimulatedMotionCue<TData>>(
    page: WebContents,
    data: unknown,
    domain: MotionRuntimeDomain,
    label: string,
    findGroup: (groupId: string) => { motionCues?: Map<string, TCue> } | undefined,
    cueDataFor: (groupId: string) => TData,
    remember: (cue: TCue) => void,
  ) {
    bindToPage('motion', page)
    return runSimulation(
      refusalAnswer,
      async (refusalNow) => {
        if (!isPlainObject(data)) {
          return ipcError(new Error('Invalid motion simulation payload'))
        }
        const groupId = data.groupId
        const cueId = data.cueId
        if (!isNonEmptyString(groupId) || !isNonEmptyString(cueId)) {
          return ipcError(new Error('groupId and cueId are required'))
        }
        if (!controllerManager.getIsInitialized()) {
          await controllerManager.init()
          const refused = refusalNow()
          if (refused) return refused
        }
        const fanout = controllerManager.getChainFanout()
        if (fanout.getChains().length === 0) {
          return ipcError(new Error('Lighting system not available'))
        }
        const group = findGroup(groupId)
        if (!group) {
          return ipcError(new Error(`${label} motion group not found: ${groupId}`))
        }
        const cue = group.motionCues?.get(cueId)
        if (!cue) {
          return ipcError(new Error(`${label} motion cue not found: ${groupId}/${cueId}`))
        }
        sendMotionSimCleared(sim.clearActive())
        // Cancel pending pan/tilt clears on every chain, so a secondary rig does not clear pan/tilt
        // mid-motion after the previous simulation stopped.
        fanout.cancelPanTiltClear()
        const cueData = cueDataFor(groupId)
        // The cue instance is shared. Each chain's call binds a per-sequencer engine internally.
        for (const chain of fanout.getChains()) {
          await cue.execute(cueData, chain.sequencer, chain.dmxLightManager)
        }
        remember(cue)
        sendMotionSimStarted(domain, { groupId, cueId })
        return { success: true as const }
      },
      'motion',
    )
  }

  const netMotionCueData = (groupId: string): CueData =>
    simCueData({ venueSize: 'Small', bpm: 120, simulationCueGroup: groupId })

  handleInvoke(ipcMain, LIGHT.START_YARG_MOTION_CUE_SIMULATION, log, (event, data: unknown) =>
    startMotionSimulation(
      event.sender,
      data,
      'yarg',
      'YARG',
      (groupId) => CueRegistry.getInstance().getGroup(groupId),
      netMotionCueData,
      (cue) => sim.setNetCue('yarg', cue),
    ),
  )

  // RB3 motion has no beat to re-run on, so the one start drives its time-based motion.
  handleInvoke(ipcMain, LIGHT.START_RB3_MOTION_CUE_SIMULATION, log, (event, data: unknown) =>
    startMotionSimulation(
      event.sender,
      data,
      'rb3',
      'RB3',
      (groupId) => getCueRegistry('rb3').getGroup(groupId),
      netMotionCueData,
      (cue) => sim.setNetCue('rb3', cue),
    ),
  )

  handleInvoke(ipcMain, LIGHT.START_AUDIO_MOTION_CUE_SIMULATION, log, (event, data: unknown) =>
    startMotionSimulation(
      event.sender,
      data,
      'audio',
      'Audio',
      (groupId) => AudioCueRegistry.getInstance().getGroup(groupId),
      () => createMockAudioCueData(1),
      (cue) => sim.setAudioCue(cue),
    ),
  )

  handleInvoke(ipcMain, LIGHT.STOP_MOTION_CUE_SIMULATION, log, async () => {
    releasePage('motion')
    await stopMotion()
    return { success: true as const }
  })

  handleInvoke(ipcMain, LIGHT.GET_SYSTEM_STATUS, log, async () => {
    return {
      success: true,
      isYargEnabled: controllerManager.getIsYargEnabled(),
      isRb3Enabled: controllerManager.getIsRb3Enabled(),
      liveInput: hostLiveInput(controllerManager),
      rb3Mode: controllerManager.getListenerLifecycle().yargRb3.getRb3Mode(),
      senderStatus: controllerManager.getSenderLifecycle().getOutputSenderStatus(),
    }
  })
}
