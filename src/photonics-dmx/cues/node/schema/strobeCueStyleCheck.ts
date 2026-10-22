import type { NodeCueFile } from '../../types/nodeCueTypes'
import { cueTypeToStrobeSlot, isCueType } from '../../types/cueTypeCatalog'

/**
 * Warn about a strobe cue saved as a primary look. Every strobe runs over the look, so the style
 * is not used.
 */
export function checkStrobeCuesSavedPrimary(
  file: NodeCueFile,
  _errors: string[],
  warnings: string[],
): void {
  if (file.mode === 'audio') return
  for (const cue of file.cues) {
    if (cue.kind !== 'lighting' || cue.style !== 'primary') continue
    if (!isCueType(cue.cueType) || cueTypeToStrobeSlot(cue.cueType) === null) continue
    warnings.push(
      `cue '${cue.name}': a ${cue.cueType} cue runs over the look, so it plays as a secondary cue.`,
    )
  }
}
