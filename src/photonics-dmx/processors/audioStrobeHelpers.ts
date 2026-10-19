import type { IAudioCue } from '../cues/interfaces/IAudioCue'
import { AudioCueRegistry } from '../cues/registries/AudioCueRegistry'
import type { AudioCueType } from '../cues/types/audioCueTypes'
import { pickRandom } from '../helpers/utils'

/** A strobe-style cue plays only in the strobe slot, so it is never the audio look. */
export function isStrobeStyle(cue: IAudioCue | null): boolean {
  return cue?.style === 'strobe'
}

export function isStrobeStyleCue(registry: AudioCueRegistry, cueType: AudioCueType): boolean {
  return isStrobeStyle(registry.getCueImplementation(cueType))
}

/** The first audio look the enabled groups offer, or any group when they offer none. */
export function firstAudioLook(registry: AudioCueRegistry): AudioCueType {
  const firstLook = (cueTypes: AudioCueType[]): AudioCueType | undefined =>
    cueTypes.find((cueType) => !isStrobeStyleCue(registry, cueType))
  return (
    firstLook(registry.getAvailableCueTypes()) ??
    firstLook(registry.getAvailableCueTypes(true)) ??
    ''
  )
}

/**
 * Picks a random strobe-style cue from the available list.
 */
export function pickStrobeCueType(
  registry: AudioCueRegistry,
  available: AudioCueType[],
): AudioCueType | null {
  const tagged = available.filter((t) => isStrobeStyleCue(registry, t))
  return pickRandom(tagged) ?? null
}

/**
 * Rolls the strobe probability and, on a hit, picks a strobe cue from the enabled groups, or from
 * every group when none is enabled. Null on a miss or when no strobe cue is available.
 */
export function rollStrobeCueType(
  registry: AudioCueRegistry,
  probabilityPct = 100,
): AudioCueType | null {
  if (probabilityPct < 100 && Math.random() * 100 >= probabilityPct) return null
  const available = registry.getAvailableCueTypes()
  const all = available.length > 0 ? available : registry.getAvailableCueTypes(true)
  const chosen = pickStrobeCueType(registry, all)
  return chosen && registry.getCueImplementation(chosen) ? chosen : null
}
