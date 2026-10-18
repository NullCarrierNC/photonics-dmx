/**
 * Holds every bundled cue and effect file to metrics/cue-versions.txt and to the files the last
 * release tag shipped, so a content change without a higher cueVersion fails. `--write` rewrites
 * the manifest, and refuses to record such a change. The rules are in cueVersionManifestCore.cjs.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const {
  BUNDLED_DIRS,
  MANIFEST,
  WRITE,
  readBundled,
  entryOf,
  renderManifest,
  parseManifest,
  compareManifest,
  compareRelease,
} = require('./cueVersionManifestCore.cjs')

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const file = join(root, MANIFEST)

/** @param {string[]} args @returns {string} what git printed */
function git(...args) {
  return execFileSync('git', ['-C', root, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    maxBuffer: 64 * 1024 * 1024,
  })
}

/**
 * The bundled files at the newest release tag HEAD descends from, or null, saying why, when there
 * is no such tag to read, as in a shallow clone or a copy outside git.
 * @returns {{ tag: string, entries: { path: string, digest: string, cueVersion: number }[] } | null}
 */
function readRelease() {
  let tag
  try {
    tag = git('describe', '--tags', '--abbrev=0', '--match', 'v*', 'HEAD').trim()
  } catch {
    console.error(
      `No release tag is reachable from HEAD, so the files are held to ${MANIFEST} alone`,
    )
    return null
  }
  try {
    const paths = git('ls-tree', '-r', '--name-only', tag, '--', ...BUNDLED_DIRS)
      .split('\n')
      .filter((path) => path.endsWith('.json'))
    return {
      tag,
      entries: paths.map((path) => entryOf({ path, text: git('show', `${tag}:${path}`) })),
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message.split('\n')[0] : String(error)
    console.error(
      `Could not read the files ${tag} shipped (${reason}), so the files are held to ${MANIFEST} alone`,
    )
    return null
  }
}

function main() {
  const entries = readBundled(root).map(entryOf)
  const recorded = existsSync(file) ? parseManifest(readFileSync(file, 'utf8')) : new Map()
  const { refused, stale } = compareManifest(recorded, entries)
  const release = readRelease()
  if (release !== null) refused.push(...compareRelease(release.entries, entries, release.tag))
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
