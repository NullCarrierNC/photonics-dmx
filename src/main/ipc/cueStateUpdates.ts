/**
 * Which cue state updates go to the renderer. A cue is resolved on every dispatch, on every rig,
 * and each resolution reports its state, so only a change and a periodic repeat go out.
 */
import type { CueStateUpdate } from '../../photonics-dmx/cues/registries/CueRegistry'
import { monotonicNowMs } from '../../shared/time'

/**
 * How often an unchanged state goes out again. The YARG cue preview clears a cue it has not heard
 * about for 200 ms, so a running cue repeats well inside that.
 */
export const CUE_STATE_REPEAT_MS = 100

/** Returns whether each update should go out, tracking the primary and secondary roles apart. */
export function createCueStateFilter(
  now: () => number = monotonicNowMs,
): (update: CueStateUpdate) => boolean {
  const lastSent = new Map<string, { key: string; at: number }>()
  return (update) => {
    const key = `${update.cueType}\u0000${update.groupId}\u0000${update.isFallback}`
    const at = now()
    const last = lastSent.get(update.cueStyle)
    if (last && last.key === key && at - last.at < CUE_STATE_REPEAT_MS) return false
    lastSent.set(update.cueStyle, { key, at })
    return true
  }
}
