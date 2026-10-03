import { createLogger } from '../../shared/logger'

const log = createLogger('forEachRig')

/** Anything a fan-out runs once per rig, named by the rig it belongs to. */
interface PerRig {
  rigId: string
}

/**
 * Runs `action` once per rig. A rig whose action throws is logged and the rest still run.
 *
 * @param what Names the action in the log, e.g. `stopping the active cue`.
 */
export function forEachRig<R extends PerRig>(
  rigs: Iterable<R>,
  what: string,
  action: (rig: R) => void,
): void {
  for (const rig of rigs) {
    try {
      action(rig)
    } catch (error) {
      log.error(`Rig ${rig.rigId} failed ${what}:`, error)
    }
  }
}

/** {@link forEachRig} for an action that settles later, awaiting each rig's in turn. */
export async function forEachRigInTurn<R extends PerRig>(
  rigs: Iterable<R>,
  what: string,
  action: (rig: R) => void | Promise<void>,
): Promise<void> {
  for (const rig of rigs) {
    try {
      await action(rig)
    } catch (error) {
      log.error(`Rig ${rig.rigId} failed ${what}:`, error)
    }
  }
}
