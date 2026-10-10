import * as path from 'path'

/**
 * Report from ConfigFile when a stored file could not be used as it was. For 'read', 'parse' and
 * 'schema' the original file is preserved under a `.corrupt-*` name and defaults are used. For
 * 'repaired' only the named fields went back to their defaults, and the rest of the file was kept.
 * For 'adjusted' the named fields took the nearest value this build uses. For 'failedClosed' the
 * named fields were held at a safe value other than their default, until they are set again. For
 * 'keysDropped' the named keys meant nothing to this build and were removed, with every value
 * kept. For 'newerVersion' the file came from a newer build and nothing is saved over it: it is
 * used as it is, or with `leftInPlace` set, this build cannot read it and defaults are used. For
 * 'repairCopied' a hand repair of a corrupt file was replaced by a whole-file save, and the repair
 * is kept under a `.repaired-*` name. For 'linkTargetMissing' the file is a link to a file that is
 * missing, and defaults are used with nothing written until a save.
 */
export type ConfigCorruptReason =
  | 'read'
  | 'parse'
  | 'schema'
  | 'repaired'
  | 'adjusted'
  | 'failedClosed'
  | 'keysDropped'
  | 'newerVersion'
  | 'repairCopied'
  | 'linkTargetMissing'

/**
 * Thrown by a ConfigFile `normalizeLoaded` hook for data only a newer build writes, such as a
 * fixture type this build lacks. Its message names what it found.
 */
export class NewerDataError extends Error {}

/**
 * What a load-time repair did: `reset` put stored values back to their defaults, `adjusted` moved
 * them to the nearest value this build uses, `failedClosed` held them at a safe value other than
 * their default, and `dropped` removed keys this build gives no meaning to.
 */
type ConfigRepairKind = 'reset' | 'adjusted' | 'failedClosed' | 'dropped'

/** Tells ConfigFile what a load-time repair changed, as one message per kind of change. */
export type ConfigRepairReport = (message: string, kind?: ConfigRepairKind) => void

export interface ConfigCorruptInfo {
  fileName: string
  filePath: string
  reason: ConfigCorruptReason
  /** human-readable, for logs and optional UI */
  message?: string
  /** Set when a file that would not load is still there, with defaults in use. */
  leftInPlace?: boolean
  /**
   * Set on a 'repaired', 'adjusted', 'failedClosed' or 'keysDropped' report for a file held as a
   * newer build's: the change is how this build reads it, and the file on disk is kept as it is.
   */
  keptOnDisk?: boolean
}

function timestampedSiblingPath(absoluteFilePath: string, kind: string, timestamp: Date): string {
  const dir = path.dirname(absoluteFilePath)
  const ext = path.extname(absoluteFilePath)
  const base = path.basename(absoluteFilePath, ext)
  const iso = timestamp.toISOString().replace(/:/g, '-')
  return path.join(dir, `${base}.${kind}-${iso}${ext}`)
}

export function corruptBackupFilePath(
  absoluteFilePath: string,
  timestamp: Date = new Date(),
): string {
  return timestampedSiblingPath(absoluteFilePath, 'corrupt', timestamp)
}

export function repairedCopyFilePath(
  absoluteFilePath: string,
  timestamp: Date = new Date(),
): string {
  return timestampedSiblingPath(absoluteFilePath, 'repaired', timestamp)
}

/** Where a file stored at `version` is kept before a load writes it back changed. */
export function olderCopyFilePath(
  absoluteFilePath: string,
  version: number,
  timestamp: Date = new Date(),
): string {
  return timestampedSiblingPath(absoluteFilePath, `v${version}`, timestamp)
}
