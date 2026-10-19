/** A stored settings file the main process could not use as it was, and what it did about it. */
export interface ConfigRecoveryFile {
  fileName: string
  /**
   * 'repaired' when only some values went back to their defaults, 'failedClosed' when some were
   * held at a safe value other than their default, 'keysDropped' when keys this version does not
   * use were removed, 'entriesRemoved' when entries that could not be read were removed,
   * 'newerVersion' when a newer build wrote the file, which is never saved over.
   */
  reason?: string
  message?: string
  /**
   * Set when a file that would not load is still there: one that could not be moved aside, one
   * still locked, a link to a missing file or one that loops, or a newer version's file this
   * version cannot read.
   */
  leftInPlace?: boolean
  /** Set on a repair to a newer version's file, which this version reads but never saves. */
  keptOnDisk?: boolean
}

/**
 * What to tell the user about settings files recovered at startup: one message for files that
 * were replaced by defaults, one for files that would not load and are still in place, one for
 * files still locked, one for files where only some values were reset, one for values held at a
 * safe value, one for files that held keys this version does not use, one for entries removed,
 * one for links to missing files, one for links that loop, one each for files from a newer
 * version that are in use or unreadable, neither of which is saved to, and one for the values this
 * version reads differently in a newer version's file.
 */
export function configRecoveryMessages(files: readonly ConfigRecoveryFile[]): string[] {
  const messages: string[] = []
  const repairReasons = new Set(['repaired', 'failedClosed', 'keysDropped', 'entriesRemoved'])
  const isRepair = (f: ConfigRecoveryFile) => repairReasons.has(f.reason ?? '')
  const repaired = files.filter((f) => f.reason === 'repaired' && f.keptOnDisk !== true)
  const failedClosed = files.filter((f) => f.reason === 'failedClosed' && f.keptOnDisk !== true)
  const keysDropped = files.filter((f) => f.reason === 'keysDropped' && f.keptOnDisk !== true)
  const removed = files.filter((f) => f.reason === 'entriesRemoved' && f.keptOnDisk !== true)
  const readDifferently = files.filter((f) => isRepair(f) && f.keptOnDisk === true)
  const newer = files.filter((f) => f.reason === 'newerVersion' && f.leftInPlace !== true)
  const newerUnreadable = files.filter((f) => f.reason === 'newerVersion' && f.leftInPlace === true)
  const missingTargets = files.filter((f) => f.reason === 'linkTargetMissing')
  const loops = files.filter((f) => f.reason === 'linkLoop')
  const locked = files.filter((f) => f.reason === 'locked')
  const heldElsewhere = new Set(['newerVersion', 'linkTargetMissing', 'linkLoop', 'locked'])
  const leftInPlace = files.filter(
    (f) => !heldElsewhere.has(f.reason ?? '') && f.leftInPlace === true,
  )
  const replaced = files.filter(
    (f) => !isRepair(f) && f.reason !== 'newerVersion' && f.leftInPlace !== true,
  )
  if (replaced.length > 0) {
    const list = replaced.map((f) => f.fileName).join(', ')
    messages.push(
      `A local settings file was invalid. Defaults were restored and your original file was saved as a backup. (${list})`,
    )
  }
  if (leftInPlace.length > 0) {
    const list = leftInPlace.map((f) => f.fileName).join(', ')
    messages.push(
      `A local settings file was invalid and could not be moved aside, so defaults are in use. Repair it and relaunch to load it, or leave it and the next save moves it aside. (${list})`,
    )
  }
  if (locked.length > 0) {
    const list = locked.map((f) => f.fileName).join(', ')
    messages.push(
      `A local settings file is locked by another program or cannot be read, so defaults are in use. The next change loads it once it can be read, or moves it aside if it still cannot. (${list})`,
    )
  }
  if (missingTargets.length > 0) {
    const list = missingTargets.map((f) => f.fileName).join(', ')
    messages.push(
      `A local settings file is a link to a file that is missing, so defaults are in use. Restore the file and relaunch to load it, or leave it and the next save writes it. (${list})`,
    )
  }
  if (loops.length > 0) {
    const list = loops.map((f) => f.fileName).join(', ')
    messages.push(
      `A local settings file is a link that loops, so defaults are in use and changes are not saved. Point the link at the file and relaunch to load it. (${list})`,
    )
  }
  if (repaired.length > 0) {
    const details = repaired
      .map((f) => (f.message ? `${f.fileName}: ${f.message}` : f.fileName))
      .join(', ')
    messages.push(
      `Some saved settings were invalid and went back to their defaults. Everything else was kept. (${details})`,
    )
  }
  if (failedClosed.length > 0) {
    const details = failedClosed
      .map((f) => (f.message ? `${f.fileName}: ${f.message}` : f.fileName))
      .join(', ')
    messages.push(
      `Some saved settings were invalid and were set to a safe value until you change them. Everything else was kept. (${details})`,
    )
  }
  if (keysDropped.length > 0) {
    const details = keysDropped
      .map((f) => (f.message ? `${f.fileName}: ${f.message}` : f.fileName))
      .join(', ')
    messages.push(
      `Some saved settings held entries this version does not use, and they were removed. Every setting was kept. (${details})`,
    )
  }
  if (removed.length > 0) {
    const details = removed
      .map((f) => (f.message ? `${f.fileName}: ${f.message}` : f.fileName))
      .join(', ')
    messages.push(
      `Some saved entries could not be read and were removed. Everything else was kept. (${details})`,
    )
  }
  if (readDifferently.length > 0) {
    const details = readDifferently
      .map((f) => (f.message ? `${f.fileName}: ${f.message}` : f.fileName))
      .join(', ')
    messages.push(
      `A settings file saved by a newer version of Photonics holds values this version reads differently. The file is kept as it is. (${details})`,
    )
  }
  if (newer.length > 0) {
    const list = newer.map((f) => f.fileName).join(', ')
    messages.push(
      `A settings file was saved by a newer version of Photonics. Its settings are in use, but changes are not saved while this version runs. (${list})`,
    )
  }
  if (newerUnreadable.length > 0) {
    const list = newerUnreadable.map((f) => f.fileName).join(', ')
    messages.push(
      `A settings file was saved by a newer version of Photonics that this version cannot read, so defaults are in use. The file is kept as it is and changes are not saved while this version runs. (${list})`,
    )
  }
  return messages
}
