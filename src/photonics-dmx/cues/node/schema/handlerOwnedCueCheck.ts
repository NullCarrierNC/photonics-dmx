import type { NodeCueFile } from '../../types/nodeCueTypes'
import { isCueType, isHandlerOwnedCueType } from '../../types/cueTypeCatalog'

/**
 * Warn about a lighting cue keyed to a cue type the cue handler plays itself, such as a blackout.
 * The handler never looks such a cue up, so it loads and never runs.
 */
export function checkHandlerOwnedCueTypes(
  file: NodeCueFile,
  _errors: string[],
  warnings: string[],
): void {
  if (file.mode === 'audio') return
  for (const cue of file.cues) {
    if (cue.kind !== 'lighting') continue
    const { cueType } = cue
    if (!isCueType(cueType) || !isHandlerOwnedCueType(cueType)) continue
    warnings.push(
      `cue '${cue.name}': the cue handler plays ${cueType} itself, so this cue never runs.`,
    )
  }
}
