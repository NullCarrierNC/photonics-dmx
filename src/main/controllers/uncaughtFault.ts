import type { ControllerLifecycle } from './ControllerLifecycle'
import type { ListenerCoordinator } from './ListenerCoordinator'
import type { AudioController } from './AudioController'
import type { ChainFanout } from '../../photonics-dmx/controllers/ChainFanout'
import type { DmxPublisher } from '../../photonics-dmx/controllers/DmxPublisher'
import type { ConsoleModeController } from './ConsoleModeController'
import type { AccessoryRuntime } from '../../photonics-dmx/controllers/AccessoryRuntime'
import type { AccessoryOutputState } from '../../photonics-dmx/controllers/AccessoryOutputState'
import { isNetworkSendError } from './SenderLifecycleController'
import { createLogger } from '../../shared/logger'

const log = createLogger('uncaughtFault')

/** How long one step of the fault response may take before the next one runs. */
const FAULT_STEP_TIMEOUT_MS = 1000

/** The manager surfaces the fault response drives. */
export interface FaultHost {
  getChainFanout(): ChainFanout
  getDmxPublisher(): Pick<DmxPublisher, 'blackoutEveryWire'> | null
  getConsoleModeController(): Pick<ConsoleModeController, 'leaveAfterFault'>
  preemptSimulation(): Promise<void>
  getAccessoryRuntime(): Pick<AccessoryRuntime, 'stopAll'>
  getAccessoryOutput(): Pick<AccessoryOutputState, 'setHeld'>
  getListenerLifecycle(): {
    yargRb3: Pick<ListenerCoordinator, 'disableYarg' | 'disableRb3'>
    audio: Pick<AudioController, 'disableAudio'>
  }
}

/**
 * Runs `step`, logging a failure, and gives up waiting on it after the step timeout. Resolves true
 * when the step settled in time.
 */
async function boundedStep(name: string, step: () => Promise<void>): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | null = null
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => {
      log.error(`${name} did not finish within ${FAULT_STEP_TIMEOUT_MS} ms, moving on`)
      resolve(false)
    }, FAULT_STEP_TIMEOUT_MS)
  })
  const run = (async () => step())().then(
    () => true,
    (error: unknown) => {
      log.error(`${name} failed:`, error)
      return true
    },
  )
  try {
    return await Promise.race([run, timeout])
  } finally {
    if (timer !== null) clearTimeout(timer)
  }
}

/**
 * The response to an uncaught exception that is not a network sender error.
 *
 * The throw may have left a controller half updated, so the graph is held `failed`: the renderer
 * shows its retry banner, and input enables and console entry are refused until a restart rebuilds
 * the graph. The accessories end their bursts first and hold every channel at 0 until the graph
 * build that lifts the fault, so the first frame after the console already carries them at 0. The
 * console is left next, since the publisher ignores cue frames while it holds a manual buffer. The
 * simulations stop off the queue, before the blackout, and a simulation start waiting on the queue
 * is refused once its turn comes. The chain fanout holds every input's dispatch from the moment the
 * fault is marked. The running cues stop and the strobe slot clears before the blackout. The
 * blackout runs through the cues and then straight to every enabled output, since the throw may
 * have come from the frame path, and the publisher holds every output dark from then until the
 * graph build that lifts the fault. The inputs stop after it. Each step is bounded so a wedged one
 * cannot hold up the rest. A restart asked for meanwhile starts once the response has settled. The
 * process carries on, since DMX receivers hold the last frame they got and an exit would leave the
 * rig lit.
 */
export async function holdFailedAfterFault(
  error: unknown,
  lifecycle: ControllerLifecycle,
  host: FaultHost,
): Promise<void> {
  if (isNetworkSendError(error) || !lifecycle.markFaulted()) return
  log.error('Holding the lighting controllers failed and dark until they are restarted')

  const listeners = host.getListenerLifecycle()
  const stopInputs = async (): Promise<void> => {
    await boundedStep('Disabling YARG', () => listeners.yargRb3.disableYarg())
    await boundedStep('Disabling RB3', () => listeners.yargRb3.disableRb3())
    await boundedStep('Disabling audio', () => listeners.audio.disableAudio())
  }
  await lifecycle.runFaultResponse(async () => {
    await boundedStep('Holding the accessories off', async () => {
      host.getAccessoryRuntime().stopAll()
      host.getAccessoryOutput().setHeld(true)
    })
    await boundedStep('Leaving the console', () =>
      host.getConsoleModeController().leaveAfterFault(),
    )
    await boundedStep('Stopping the simulations', () => host.preemptSimulation())
    await boundedStep('Stopping the running cues', async () => {
      const fanout = host.getChainFanout()
      fanout.stopActiveCue('yarg')
      fanout.stopActiveCue('rb3')
      fanout.audioClearCurrentCue()
    })
    await boundedStep('Clearing the strobe slot', async () =>
      host.getChainFanout().strobeState.reset(),
    )
    await boundedStep('Blackout', () => host.getChainFanout().blackout(0))
    await boundedStep('Blacking out every output', async () =>
      host.getDmxPublisher()?.blackoutEveryWire(),
    )
    await stopInputs()

    // An enable or restart running now binds its input as it lands, so the inputs are stopped
    // again once it settles, unless a restart has cleared the fault by then. One that outlasts
    // the wait gets that stop queued behind it, and the response settles so a Retry can start.
    const stopAgain = async (): Promise<void> => {
      if (lifecycle.isFaulted()) await stopInputs()
    }
    const landed = await boundedStep('Waiting for the running toggle', () =>
      lifecycle.awaitActiveOp(),
    )
    if (landed) {
      await stopAgain()
    } else {
      void lifecycle.runQueuedOp(stopAgain)
    }
  })
}
