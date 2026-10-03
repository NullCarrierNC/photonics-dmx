/**
 * File renames and reads retried through transient locks, whole-file writes made through a temp
 * file, and the path a linked file's contents live at.
 */
import * as fs from 'fs'
import * as fsPromises from 'fs/promises'
import * as path from 'path'
import { createLogger } from '../../shared/logger'
import { clearBlockingCall, markBlockingCall } from '../../shared/blockingCallMarker'

const log = createLogger('atomicFileWrite')

/** Failures another process holding the file can cause, which a short wait clears. */
const TRANSIENT_LOCK_CODES = new Set(['EPERM', 'EACCES', 'EBUSY', 'ENOTEMPTY'])
const LOCK_RETRY_DELAYS_MS = [10, 20, 40, 80, 160]

function isTransientLockFailure(error: unknown, attempt: number): boolean {
  const code = (error as NodeJS.ErrnoException)?.code
  return !!code && TRANSIENT_LOCK_CODES.has(code) && attempt < LOCK_RETRY_DELAYS_MS.length
}

/**
 * Runs a synchronous file operation, waiting out a transient failure in place. The main thread is
 * held for all of it, so the hang watchdog is told the call by `label`.
 */
function retrySync<R>(label: string, operation: () => R): R {
  markBlockingCall(label)
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        return operation()
      } catch (error) {
        if (!isTransientLockFailure(error, attempt)) throw error
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, LOCK_RETRY_DELAYS_MS[attempt])
      }
    }
  } finally {
    clearBlockingCall()
  }
}

/** The load path is synchronous, so its move-aside waits out a transient failure in place. */
export function renameSyncWithRetry(from: string, to: string): void {
  retrySync(`rename ${path.basename(to)}`, () => fs.renameSync(from, to))
}

/** Reads a text file on the synchronous load path, waiting out a transient failure in place. */
export function readFileSyncWithRetry(filePath: string): string {
  return retrySync(`read ${path.basename(filePath)}`, () => fs.readFileSync(filePath, 'utf-8'))
}

/**
 * Renames with retry-and-backoff for transient Windows file-lock errors.
 *
 * On Windows, rename() fails with EPERM/EACCES/EBUSY when the source temp file or
 * the destination is momentarily held open by another process (antivirus real-time
 * scanning, Controlled Folder Access, cloud-sync of AppData, or the search indexer).
 * These locks clear within tens of milliseconds, so a short backoff almost always
 * succeeds. Non-transient errors (e.g. ENOSPC, ENOENT) are re-thrown immediately.
 */
export async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await fsPromises.rename(from, to)
      return
    } catch (error) {
      if (!isTransientLockFailure(error, attempt)) {
        throw error
      }
      const delay = LOCK_RETRY_DELAYS_MS[attempt]
      const code = (error as NodeJS.ErrnoException).code
      log.warn(
        `Rename of ${to} hit ${code}, retrying in ${delay}ms (attempt ${attempt + 1}/${LOCK_RETRY_DELAYS_MS.length})`,
      )
      await new Promise((resolve) => setTimeout(resolve, delay))
    }
  }
}

/** Links followed to reach a file before giving up on a loop. */
const MAX_LINK_HOPS = 40

/**
 * The path a file's contents live at: the file itself, or the end of the chain of links it is kept
 * as, which need not exist yet.
 */
export function linkTargetPath(filePath: string): string {
  let target = filePath
  for (let hops = 0; isSymbolicLink(target); hops++) {
    if (hops === MAX_LINK_HOPS) throw new Error(`${filePath} is a loop of links`)
    target = path.resolve(path.dirname(target), fs.readlinkSync(target))
  }
  return target
}

function isSymbolicLink(filePath: string): boolean {
  try {
    return fs.lstatSync(filePath).isSymbolicLink()
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return false
    throw error
  }
}

/**
 * Write a file through a temp file beside it and a rename, so a process killed or a disk filled
 * mid-write leaves either the file as it was or the new one whole. A failed write removes its temp
 * file.
 */
export async function writeFileAtomic(filePath: string, contents: string): Promise<void> {
  const unique = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
  const tempPath = path.join(path.dirname(filePath), `.${path.basename(filePath)}.tmp.${unique}`)
  try {
    await fsPromises.writeFile(tempPath, contents, 'utf-8')
    await renameWithRetry(tempPath, filePath)
  } catch (error) {
    try {
      await fsPromises.unlink(tempPath)
    } catch {
      // The temp file never landed.
    }
    throw error
  }
}
