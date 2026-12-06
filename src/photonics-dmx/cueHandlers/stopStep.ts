import type { Logger } from '../../shared/logger'

/** Runs one step of a stop. A step that throws is logged and the steps after it still run. */
export function runStopStep(log: Logger, what: string, step: () => void): void {
  try {
    step()
  } catch (error) {
    log.error(`Failed ${what}:`, error)
  }
}
