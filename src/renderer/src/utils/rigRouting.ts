/**
 * Rig list reads and the output routing kept in step with them, shared by Light Layout and
 * Preferences, Active Rigs.
 */
import type { DmxRig } from '../../../photonics-dmx/types'
import { getDmxRigs, saveDmxRig } from '../ipcApi'
import type { ToastType } from '../hooks/useToast'
import { createLogger } from '../../../shared/logger'

const log = createLogger('rigRouting')

type ShowToast = (message: string, type?: ToastType, duration?: number) => void

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/**
 * A copy of `rig` with `outputs` stripped, so it publishes to every enabled wire sender. Applied
 * wherever the routing UI hides (one rig left, or multiple active rigs turned off), so no rig
 * stays on a routing choice the user can no longer see or edit.
 */
export function clearRigOutputs(rig: DmxRig): DmxRig {
  if (rig.outputs === undefined) {
    return rig
  }
  const { outputs: _omit, ...rest } = rig
  return rest
}

/** The rigs to list after a delete, with the routing clear's answer or why it did not land. */
type RigsLeft = { listed: DmxRig[]; result?: unknown; failure?: string }

async function clearRoutingOfLoneRig(left: DmxRig[]): Promise<RigsLeft> {
  if (left.length !== 1) return { listed: left }
  const cleared = clearRigOutputs(left[0])
  if (cleared === left[0]) return { listed: left }
  try {
    const result = await saveDmxRig(cleared)
    if (!result.success) return { listed: left, result, failure: result.error }
    return { listed: [cleared], result }
  } catch (error) {
    log.error('Failed to clear the routing of the rig left:', error)
    return { listed: left, failure: errorText(error) }
  }
}

/**
 * The rigs a delete leaves, read from main so a rig another window created meanwhile counts. A
 * single rig left hides the routing UI, so its outputs go. `localLeft` stands in when the read
 * fails, and a lone routed rig in it is reported as not cleared.
 */
export async function rigsLeftAfterDelete(localLeft: DmxRig[]): Promise<RigsLeft> {
  let left: DmxRig[]
  try {
    left = await getDmxRigs()
  } catch (error) {
    log.error('Failed to refresh rigs after delete, using the local list:', error)
    const routed = localLeft.length === 1 && localLeft[0].outputs !== undefined
    return { listed: localLeft, failure: routed ? errorText(error) : undefined }
  }
  return clearRoutingOfLoneRig(left)
}

/** Says that `deletedName` is gone but the routing of the rig left could not be cleared. */
export function reportRoutingNotCleared(
  showToast: ShowToast,
  deletedName: string,
  left: DmxRig,
  failure: string,
): void {
  showToast(
    `Rig deleted: ${deletedName}, but the output routing of ${left.name} could not be cleared. ${failure}`,
    'error',
    8000,
  )
}

/** Says that the rig list could not be read. */
export function reportRigListLoadFailure(showToast: ShowToast, error: unknown): void {
  showToast(`Failed to load the rigs. ${errorText(error)}`, 'error', 8000)
}
