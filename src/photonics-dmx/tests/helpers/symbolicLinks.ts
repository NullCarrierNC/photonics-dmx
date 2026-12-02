import { it, jest } from '@jest/globals'

/**
 * Whether this account can make a symbolic link, tried in a scratch folder. It reads the real file
 * system, so a test file that mocks `fs` gets the same answer as one that does not.
 */
function canMakeLinks(): boolean {
  const fs = jest.requireActual<typeof import('fs')>('fs')
  const os = jest.requireActual<typeof import('os')>('os')
  const path = jest.requireActual<typeof import('path')>('path')
  const probe = fs.mkdtempSync(path.join(os.tmpdir(), 'symbolic-link-probe-'))
  try {
    fs.writeFileSync(path.join(probe, 'target.txt'), '')
    fs.symlinkSync(path.join(probe, 'target.txt'), path.join(probe, 'link.txt'))
    return true
  } catch {
    return false
  } finally {
    fs.rmSync(probe, { recursive: true, force: true })
  }
}

/**
 * A test that makes symbolic links. Windows refuses a link to an account without the right to make
 * one, so there, and only when the probe is refused, the test is skipped.
 */
export const itWithLinks = process.platform === 'win32' && !canMakeLinks() ? it.skip : it
