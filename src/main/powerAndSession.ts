import type { OutputFaultHold } from '../photonics-dmx/controllers/OutputFaultHold'
import { createLogger } from '../shared/logger'

const log = createLogger('PowerAndSession')

/** The part of Electron's powerMonitor read here. */
interface PowerEvents {
  on(event: 'suspend' | 'resume', listener: () => void): unknown
}

/** The part of Electron's powerSaveBlocker used here. */
interface PowerBlocker {
  start(type: 'prevent-app-suspension'): number
  stop(id: number): unknown
}

/** A window's events for a Windows shutdown, restart or log off, and for its own close. */
export interface SessionEndWindow {
  on(event: 'query-session-end' | 'session-end', listener: () => void): unknown
  removeListener(event: 'query-session-end' | 'session-end', listener: () => void): unknown
  once(event: 'closed', listener: () => void): unknown
}

/** The part of Electron's app read here. */
interface WindowEvents {
  on(
    event: 'browser-window-created',
    listener: (event: unknown, window: SessionEndWindow) => void,
  ): unknown
}

export interface PowerAndSessionDeps {
  /** Announces each window the app opens, for the life of the process. */
  app: WindowEvents
  powerMonitor: PowerEvents
  powerSaveBlocker: PowerBlocker
  /** Runs `listener` after each change to the enabled wire outputs, for the life of the process. */
  onWireOutputsChanged: (listener: () => void) => unknown
  hasEnabledWireOutputs: () => boolean
  /** Stops counting failed network sends toward turning a sender off, until the counts restart. */
  pauseSendFailureCounts: () => void
  /** Starts the count of each open run of failed network sends again from now and lifts a pause. */
  restartSendFailureCounts: () => void
  /** Holds every wire output on the zero universe. */
  faultHold: Pick<OutputFaultHold, 'setHeld'>
  /** Starts the app's shutdown without asking any page about unsaved changes. */
  shutdown: () => void
}

/**
 * Keeps the machine from idle sleep while any wire output is on, and holds every wire output on
 * the zero universe while it sleeps anyway, since DMX receivers hold the last frame they got. A
 * Windows session end heard by any open window holds them dark for the rest of the run before the
 * app shuts down. A fault's hold and the master blackout stay as they are.
 */
export class PowerAndSession {
  private blockerId: number | null = null
  private sessionEnding = false

  constructor(private readonly deps: PowerAndSessionDeps) {
    deps.onWireOutputsChanged(this.onWireOutputsChanged)
    deps.powerMonitor.on('suspend', this.onSuspend)
    deps.powerMonitor.on('resume', this.onResume)
    deps.app.on('browser-window-created', (_event, window) => this.watchSessionEnd(window))
    this.onWireOutputsChanged()
  }

  /** Ends the app with every wire output dark when Windows ends the session under `window`. */
  private watchSessionEnd(window: SessionEndWindow): void {
    window.on('query-session-end', this.onSessionEnd)
    window.on('session-end', this.onSessionEnd)
    window.once('closed', () => {
      window.removeListener('query-session-end', this.onSessionEnd)
      window.removeListener('session-end', this.onSessionEnd)
    })
  }

  /** Runs inside the sender manager's enable and disable, so a failure here is only logged. */
  private readonly onWireOutputsChanged = (): void => {
    try {
      const wanted = this.deps.hasEnabledWireOutputs()
      if (wanted && this.blockerId === null) {
        this.blockerId = this.deps.powerSaveBlocker.start('prevent-app-suspension')
      } else if (!wanted && this.blockerId !== null) {
        this.deps.powerSaveBlocker.stop(this.blockerId)
        this.blockerId = null
      }
    } catch (error) {
      log.error('Could not change the sleep blocker for the wire outputs:', error)
    }
  }

  /**
   * Pauses the count of failed network sends, then holds every output dark. A resend that fails
   * between a wake and the resume event counts toward nothing, however long the clock ran asleep.
   */
  private readonly onSuspend = (): void => {
    log.info('The system is going to sleep, holding every output dark')
    this.deps.pauseSendFailureCounts()
    this.deps.faultHold.setHeld(true, 'sleep')
  }

  /**
   * Windows skips before-quit for a shutdown, restart or log off and may end the process soon
   * after, so the hold hands every wire sender the zero universe before the shutdown starts. The
   * hold stays for the rest of the run. Windows asks and then ends, on every open window, and the
   * first of those acts.
   */
  private readonly onSessionEnd = (): void => {
    if (this.sessionEnding) return
    this.sessionEnding = true
    this.deps.faultHold.setHeld(true, 'sessionEnd')
    log.warn('Windows is ending the session, shutting down with every output dark')
    this.deps.shutdown()
  }

  /**
   * Restarts the count of each open run of failed network sends and lifts its pause, then lets go
   * of the sleep hold only. A send that fails as the look returns counts from the wake, and any
   * other hold keeps the outputs dark.
   */
  private readonly onResume = (): void => {
    log.info('The system woke, letting go of the sleep hold')
    this.deps.restartSendFailureCounts()
    this.deps.faultHold.setHeld(false, 'sleep')
  }
}
