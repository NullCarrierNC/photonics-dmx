/**
 * The files a commit would hold, as git lists them with every exclude file applied, for the
 * checks that read only those.
 */
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

/**
 * @param {string} root the repository root
 * @returns {string[]} repo-relative paths that are tracked, or untracked and not ignored, and on
 *   disk
 */
export function committableFiles(root) {
  const listed = execFileSync(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  )
  return listed.split('\0').filter((path) => path !== '' && existsSync(join(root, path)))
}
