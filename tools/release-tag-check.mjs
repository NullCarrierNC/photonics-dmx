/**
 * Refuses a release tag other than `v` and package.json's version, which names the installers, and
 * a tag on a commit neither origin/development nor origin/main holds. release.yml runs it with the
 * pushed tag in RELEASE_TAG, in a clone of the whole history.
 */
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const MAINLINE = ['origin/development', 'origin/main']

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const tag = process.env.RELEASE_TAG

/** The exit status of a git command run in the clone. */
const git = (...args) => spawnSync('git', args, { cwd: root, stdio: 'ignore' }).status

if (!tag) {
  console.error('RELEASE_TAG names no tag to check')
  process.exit(1)
}
if (tag !== `v${version}`) {
  console.error(
    `${tag} does not name package.json's version ${version}. Tag v${version}, or set the version and tag again.`,
  )
  process.exit(1)
}
const present = MAINLINE.filter(
  (ref) => git('rev-parse', '--verify', '--quiet', `${ref}^{commit}`) === 0,
)
if (present.length === 0) {
  console.error(`neither ${MAINLINE.join(' nor ')} is in this clone. Check out the whole history.`)
  process.exit(1)
}
const holder = present.find((ref) => git('merge-base', '--is-ancestor', 'HEAD', ref) === 0)
if (holder === undefined) {
  console.error(
    `${tag} tags a commit on neither ${MAINLINE.join(' nor ')}. Tag a commit on development or main.`,
  )
  process.exit(1)
}
console.log(`${tag} names package.json's version on ${holder}`)
