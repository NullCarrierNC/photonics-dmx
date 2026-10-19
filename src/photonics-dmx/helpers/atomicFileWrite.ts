/**
 * File renames and reads retried through transient locks, whole-file writes made through a temp
 * file, new files written through a flushed handle, and the path a linked file's contents live at.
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
  await retryAsync(() => fsPromises.rename(from, to), `Rename of ${to}`)
}

/** Reads a text file, waiting out a transient failure between attempts. */
export function readFileWithRetry(filePath: string): Promise<string> {
  return retryAsync(() => fsPromises.readFile(filePath, 'utf-8'), `Read of ${filePath}`)
}

/** Runs a file operation, waiting out a transient failure between attempts. */
async function retryAsync<R>(operation: () => Promise<R>, what: string): Promise<R> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await operation()
    } catch (error) {
      if (!isTransientLockFailure(error, attempt)) {
        throw error
      }
      const delay = LOCK_RETRY_DELAYS_MS[attempt]
      const code = (error as NodeJS.ErrnoException).code
      log.warn(
        `${what} hit ${code}, retrying in ${delay}ms (attempt ${attempt + 1}/${LOCK_RETRY_DELAYS_MS.length})`,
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

/** Why a path that is a link cannot be followed: its chain ends at a missing file, or loops. */
export function brokenLinkAt(filePath: string): 'targetMissing' | 'loop' | undefined {
  if (!isSymbolicLink(filePath)) return undefined
  try {
    fs.statSync(filePath)
    return undefined
  } catch (error) {
    const code = errorCode(error)
    if (code === 'ENOENT') return 'targetMissing'
    return code === 'ELOOP' ? 'loop' : undefined
  }
}

function isSymbolicLink(filePath: string): boolean {
  try {
    return fs.lstatSync(filePath).isSymbolicLink()
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return false
    throw error
  }
}

/** Whether a failure is one another process holding the file can cause. */
export function isLockFailure(error: unknown): boolean {
  const code = errorCode(error)
  return typeof code === 'string' && TRANSIENT_LOCK_CODES.has(code)
}

/** The `code` a failed file operation carries, if it carries one. */
export function errorCode(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
}

/** Flushes what a path holds to the disk through a handle opened with `flags`. */
async function flush(target: string, flags: string): Promise<void> {
  const handle = await fsPromises.open(target, flags)
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}

/** What a file system that cannot flush a folder answers. */
const FOLDER_FLUSH_UNSUPPORTED = new Set(['EINVAL', 'ENOTSUP', 'EOPNOTSUPP'])

/** Folders whose flush failed in this process, which are not reported again. */
const foldersFlushFailed = new Set<string>()

/**
 * Flushes the folder of a file just renamed into place, so the rename survives a power cut. Windows
 * opens no handle on a folder and needs none. Any failure but a file system that cannot flush a
 * folder is logged once per folder, as the rename has already replaced the file.
 */
async function flushFolder(filePath: string): Promise<void> {
  if (process.platform === 'win32') return
  const folder = path.dirname(filePath)
  try {
    await flush(folder, 'r')
  } catch (error) {
    const code = errorCode(error)
    if (FOLDER_FLUSH_UNSUPPORTED.has(String(code)) || foldersFlushFailed.has(folder)) return
    foldersFlushFailed.add(folder)
    const reason = typeof code === 'string' ? code : String(error)
    log.warn(`Wrote ${filePath}, but flushing its folder failed (${reason})`)
  }
}

/**
 * Write a file through a flushed temp file beside it and a rename, so a process killed, a disk
 * filled or the power cut mid-write leaves either the file as it was or the new one whole. The
 * rename is the commit point: a failure before it rejects, leaving the file as it was and no temp
 * file, and a folder flush that fails after it is logged and the write resolves.
 */
export async function writeFileAtomic(
  filePath: string,
  contents: string | Uint8Array,
): Promise<void> {
  const unique = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
  const tempPath = path.join(path.dirname(filePath), `.${path.basename(filePath)}.tmp.${unique}`)
  try {
    await fsPromises.writeFile(tempPath, contents, 'utf-8')
    // Windows flushes only through a handle that can write, and a scanner can hold the new file.
    await retryAsync(() => flush(tempPath, 'r+'), `Flush of ${tempPath}`)
    await renameWithRetry(tempPath, filePath)
  } catch (error) {
    try {
      await fsPromises.unlink(tempPath)
    } catch {
      // The temp file never landed.
    }
    throw error
  }
  await flushFolder(filePath)
}

/**
 * Write a file that must not exist yet through a flushed handle, then flush its folder. A path
 * that holds a file rejects with EEXIST. A failure once the file exists removes it, and a folder
 * flush that fails is logged and the write resolves, as for {@link writeFileAtomic}.
 */
export async function writeNewFile(filePath: string, contents: string): Promise<void> {
  const handle = await fsPromises.open(filePath, 'wx')
  try {
    try {
      await handle.writeFile(contents, 'utf-8')
      await handle.sync()
    } finally {
      await handle.close()
    }
  } catch (error) {
    try {
      await fsPromises.unlink(filePath)
    } catch {
      // Already gone.
    }
    throw error
  }
  await flushFolder(filePath)
}
