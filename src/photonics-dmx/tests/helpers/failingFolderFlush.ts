import * as fsPromises from 'fs/promises'
import * as path from 'path'
import { it, jest } from '@jest/globals'

const actual = jest.requireActual<typeof import('fs/promises')>('fs/promises')

/** A test that a folder is flushed. Windows flushes no folder, so there it is skipped. */
export const itFlushesFolders = process.platform === 'win32' ? it.skip : it

/**
 * Makes every flush of `folder` fail with EIO. A suite mocks `fs/promises` with an `open` that
 * wraps the real one, and every other path opens and flushes as usual.
 */
export function failFolderFlush(folder: string): void {
  jest.mocked(fsPromises.open).mockImplementation(async (target, flags, mode) => {
    const handle = await actual.open(target, flags, mode)
    if (path.resolve(String(target)) === path.resolve(folder)) {
      handle.sync = async () => {
        throw Object.assign(new Error('EIO: i/o error, fsync'), { code: 'EIO' })
      }
    }
    return handle
  })
}

/** Records the base name of every path flushed from here on, in order. */
export function recordFlushes(): string[] {
  const flushed: string[] = []
  jest.mocked(fsPromises.open).mockImplementation(async (target, flags, mode) => {
    const handle = await actual.open(target, flags, mode)
    const sync = handle.sync.bind(handle)
    handle.sync = async () => {
      flushed.push(path.basename(String(target)))
      await sync()
    }
    return handle
  })
  return flushed
}

/** Opens and flushes every path as the real `fs/promises` does. */
export function restoreFolderFlush(): void {
  jest.mocked(fsPromises.open).mockImplementation(actual.open)
}
