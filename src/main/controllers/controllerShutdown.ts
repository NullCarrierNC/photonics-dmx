/**
 * App-exit teardown, the mirror of `controllerRestart` for the path that does not come back up.
 */
import type { ControllerLifecycle } from './ControllerLifecycle'
import type { ControllerGraph } from './ControllerGraph'
import type { ListenerLifecycleController } from './ListenerLifecycleController'
import type { SenderLifecycleController } from './SenderLifecycleController'
import { createLogger } from '../../shared/logger'

const log = createLogger('ControllerManager')

/** The manager surfaces the shutdown routine drives. */
export interface ControllerShutdownContext {
  lifecycle: ControllerLifecycle
  graph: ControllerGraph
  listenerLifecycle: ListenerLifecycleController
  senderLifecycle: SenderLifecycleController
  setInitialized(value: boolean): void
  /** The consumers registered to drop state tied to the engine, as a restart also runs them. */
  teardownListeners(): ReadonlyArray<() => void>
}

/**
 * Tears down every controller in reverse order of initialization.
 *
 * The publisher goes first, out of that order on purpose. It marks itself shut down before it
 * sends its blackout, so from that point no look reaches the wire: each sender repeats the zero
 * universe until it is disabled, and the rig is already dark for everything below. The listener
 * teardown under it is network and audio work, it is where a hang is most likely, and
 * `Application.shutdown` arms a hard exit over the whole sequence, so leaving the rig lit through
 * it is the failure worth designing out.
 *
 * Each listener is disabled in its own try so one failure does not strand the rest, and the phase
 * allows 'shuttingDown' as a starting point so a retry after a failed teardown can run again.
 */
export async function runControllerShutdown(ctx: ControllerShutdownContext): Promise<void> {
  ctx.lifecycle.assertPhase(
    ['initializing', 'running', 'restarting', 'consoleMode', 'failed', 'shuttingDown'],
    'shutdown',
  )
  ctx.lifecycle.setPhase('shuttingDown')
  log.info('ControllerManager shutdown: starting')

  ctx.graph.shutdownPublisherSafe()
  // A toggle or restart already under way may be binding a listener. Let it finish, so the
  // listener it binds is one the disables below find.
  await ctx.lifecycle.awaitActiveOp()

  for (const listener of ctx.teardownListeners()) {
    try {
      listener()
    } catch (err) {
      log.error('Error running a shutdown teardown callback:', err)
    }
  }

  try {
    await ctx.listenerLifecycle.yargRb3.disableYarg()
    log.info('ControllerManager shutdown: YARG disabled')
  } catch (err) {
    log.error('Error disabling YARG:', err)
  }

  try {
    await ctx.listenerLifecycle.yargRb3.disableRb3()
    log.info('ControllerManager shutdown: RB3 disabled')
  } catch (err) {
    log.error('Error disabling RB3:', err)
  }

  try {
    await ctx.listenerLifecycle.audio.disableAudio()
    log.info('ControllerManager shutdown: Audio disabled')
  } catch (err) {
    log.error('Error disabling Audio:', err)
  }

  // Each of these catches and logs its own failures, so the sender shutdown below always runs.
  await ctx.graph.disposeLoaders()
  ctx.graph.shutdownDomainCueHandlerRefs()
  ctx.graph.disposeChainsForShutdown()
  ctx.graph.destroyClock()

  try {
    await ctx.senderLifecycle.shutdownSenderOnAppExit()
    log.info('ControllerManager shutdown: sender manager stopped')
  } catch (err) {
    log.error('Error shutting down sender manager:', err)
  }

  ctx.setInitialized(false)
  log.info('ControllerManager shutdown: completed')
}
