import { describe, it } from '@jest/globals'

/**
 * A test that puts a file named with a colon on disk. Windows reads the colon as a stream of the
 * file before it, so the file is never there, and the test is skipped.
 */
export const itWithColonNames = process.platform === 'win32' ? it.skip : it

/** A block of {@link itWithColonNames} tests. */
export const describeWithColonNames = process.platform === 'win32' ? describe.skip : describe
