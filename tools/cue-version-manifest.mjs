/**
 * Holds every bundled cue and effect file to metrics/cue-versions.txt, so a content change without
 * a higher cueVersion fails. `--write` rewrites the manifest, and refuses to record such a change.
 * The rules are in cueVersionManifestCore.cjs.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const {
  MANIFEST,
  WRITE,
  readBundled,
  entryOf,
  renderManifest,
  parseManifest,
  compareManifest,
} = require('./cueVersionManifestCore.cjs')

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const file = join(root, MANIFEST)

function main() {
  const entries = readBundled(root).map(entryOf)
  const recorded = existsSync(file) ? parseManifest(readFileSync(file, 'utf8')) : new Map()
  const { refused, stale } = compareManifest(recorded, entries)
  refused.forEach((line) => console.error(line))
  if (process.argv.includes('--write')) {
    if (refused.length > 0) {
      console.error('Raise the cueVersion of each file above, then write again')
      process.exitCode = 1
      return
    }
    writeFileSync(file, renderManifest(entries))
    console.log(`Wrote ${MANIFEST}: ${entries.length} bundled files`)
    return
  }
  stale.forEach((line) => console.error(line))
  if (refused.length > 0 || stale.length > 0) {
    if (refused.length > 0) console.error('Raise the cueVersion of each changed file')
    if (stale.length > 0) console.error(`Record the rest with ${WRITE}`)
    process.exitCode = 1
    return
  }
  console.log(`Cue versions: ${entries.length} bundled files match ${MANIFEST}`)
}

try {
  main()
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
}
