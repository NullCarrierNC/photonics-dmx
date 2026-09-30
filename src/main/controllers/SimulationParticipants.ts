import { createLogger } from '../../shared/logger'

const log = createLogger('SimulationParticipants')

/** A simulation that drives the rig chains, and how to stop it. */
export interface SimulationParticipant {
  /** Names the simulation in the log when its stop fails. */
  name: string
  stop(): void | Promise<void>
}

/**
 * The simulations an input stops before it takes the rig chains. Each stop runs in turn, and one
 * that fails is logged, so the rest still stop and the caller carries on.
 */
export class SimulationParticipants {
  private readonly participants: SimulationParticipant[] = []

  /** Adds a participant. Returns the function that removes it. */
  public add(participant: SimulationParticipant): () => void {
    this.participants.push(participant)
    return () => {
      const i = this.participants.indexOf(participant)
      if (i !== -1) this.participants.splice(i, 1)
    }
  }

  public async stopAll(): Promise<void> {
    for (const participant of [...this.participants]) {
      try {
        await participant.stop()
      } catch (error) {
        log.error(`Stopping the ${participant.name} failed:`, error)
      }
    }
  }
}
