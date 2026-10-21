/**
 * Refuses a release tag other than `v` and package.json's version, which names the installers.
 * release.yml runs it with the pushed tag in RELEASE_TAG.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const tag = process.env.RELEASE_TAG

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
console.log(`${tag} names package.json's version`)
