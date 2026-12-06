import type { NodeCueFile } from '../../types/nodeCueTypes'
import { drawsOnStrobeGroup, strobeGroupReaders, strobeGroupWarning } from '../strobeGroupRule'

/** Warn about a cue that is not a strobe cue naming the strobe group, which it finds empty. */
export function checkStrobeGroupOutsideStrobeCues(
  file: NodeCueFile,
  _errors: string[],
  warnings: string[],
): void {
  for (const cue of file.cues) {
    if (drawsOnStrobeGroup(cue)) continue
    for (const reader of strobeGroupReaders(cue.nodes)) {
      warnings.push(strobeGroupWarning(cue.name, reader.label))
    }
  }
}
