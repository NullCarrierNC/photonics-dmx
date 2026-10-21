/**
 * Tells the stored cue and effect files an older release wrote, which load on the rules that
 * release drew them with.
 */
import { isPlainObject } from '../../../../shared/plainObject'
import type { NodeFileKind } from './shippedNodeFiles'

/** The libraries v0.7.0-alpha.7 shipped: folder under `node-data`, group id, cueVersion. */
const ALPHA_7_LIBRARIES: ReadonlyArray<readonly [string, string, number]> = [
  ['cues/audio', 'audio-70s-light-organs', 2],
  ['cues/audio', 'audio-disco', 2],
  ['cues/audio', 'audio-motion-default', 2],
  ['cues/audio', 'audio-rock', 2],
  ['cues/audio', 'audio-stagekit', 2],
  ['cues/rb3', 'rb3-bloom', 1],
  ['cues/rb3', 'rb3-glow', 1],
  ['cues/rb3', 'rb3-mirror-blended', 1],
  ['cues/rb3', 'rb3-mirror', 2],
  ['cues/rb3', 'rb3-motion-default', 1],
  ['cues/rb3', 'rb3-stagekit-reversed', 1],
  ['cues/rb3', 'rb3-stagekit-wash', 1],
  ['cues/rb3', 'rb3-stagekit', 6],
  ['cues/rb3', 'rb3-trail', 1],
  ['cues/yarg', 'stage-kit-alt-1', 0],
  ['cues/yarg', 'yarg-alt1', 2],
  ['cues/yarg', 'yarg-fade', 4],
  ['cues/yarg', 'yarg-motion-default', 2],
  ['cues/yarg', 'yarg-stagekit', 10],
  ['effects/audio', 'audio-core-effects', 1],
  ['effects/audio', 'audio-stagekit-effects', 1],
  ['effects/yarg', 'yarg-core-effects', 7],
  ['effects/yarg', 'yarg-fade-effects', 1],
  ['effects/yarg', 'yarg-stagekit-effects', 1],
]

const cueVersionOf = (file: Record<string, unknown>): number =>
  typeof file.cueVersion === 'number' ? file.cueVersion : 0

/**
 * Whether a parsed file of `kind` is one an older release wrote: format version 1 with no shipped
 * marker, or a library v0.7.0-alpha.7 shipped at its cueVersion there or an older one.
 */
export function isOlderReleaseFile(kind: NodeFileKind, file: unknown): boolean {
  if (!isPlainObject(file) || file.version !== 1) return false
  if (file.bundled !== true) return true
  if (!isPlainObject(file.group)) return false
  const folder = `${kind}/${String(file.mode)}`
  const { id } = file.group
  return ALPHA_7_LIBRARIES.some(
    ([shippedFolder, groupId, cueVersion]) =>
      shippedFolder === folder && groupId === id && cueVersionOf(file) <= cueVersion,
  )
}
