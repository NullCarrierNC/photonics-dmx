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

export interface PowerAndSessionDeps {
  powerMonitor: PowerEvents
  powerSaveBlocker: PowerBlocker
  /** Runs `listener` after each change to the enabled wire outputs, for the life of the process. */
  onWireOutputsChanged: (listener: () => void) => unknown
  hasEnabledWireOutputs: () => boolean
  /** Holds every wire output on the zero universe. */
  faultHold: Pick<OutputFaultHold, 'setHeld'>
}

/**
 * Keeps the machine from idle sleep while any wire output is on, and holds every wire output on
 * the zero universe while it sleeps anyway, since DMX receivers hold the last frame they got.
 * A fault's hold and the master blackout stay as they are.
 */
export class PowerAndSession {
  private blockerId: number | null = null

  constructor(private readonly deps: PowerAndSessionDeps) {
    deps.onWireOutputsChanged(this.onWireOutputsChanged)
    deps.powerMonitor.on('suspend', this.onSuspend)
    deps.powerMonitor.on('resume', this.onResume)
    this.onWireOutputsChanged()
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

  private readonly onSuspend = (): void => {
    log.info('The system is going to sleep, holding every output dark')
    this.deps.faultHold.setHeld(true, 'sleep')
  }

  /** Lets go of the sleep hold only, so any other hold still keeps the outputs dark. */
  private readonly onResume = (): void => {
    log.info('The system woke, letting go of the sleep hold')
    this.deps.faultHold.setHeld(false, 'sleep')
  }
}
