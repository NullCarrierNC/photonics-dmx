/**
 * The bundled cueVersion manifest: each bundled cue and effect file with a digest of its content
 * without `cueVersion`, and its `cueVersion`. cue-version-manifest.mjs owns the exit code and the
 * write.
 */
// eslint-disable-next-line @typescript-eslint/no-require-imports -- this file is CommonJS
const { createHash } = require('node:crypto')
// eslint-disable-next-line @typescript-eslint/no-require-imports -- this file is CommonJS
const { readdirSync, readFileSync } = require('node:fs')
// eslint-disable-next-line @typescript-eslint/no-require-imports -- this file is CommonJS
const { join, relative, sep } = require('node:path')

/** The folders whose .json files are bundled cue and effect files, relative to the repository. */
const BUNDLED_DIRS = ['resources/defaults/node-data']
const MANIFEST = 'metrics/cue-versions.txt'
const WRITE = 'npm run cue-version:manifest -- --write'
const HEADER = [
  'Auto-generated: each bundled cue and effect file, a digest of its content without cueVersion, and its cueVersion.',
  `A content change needs a higher cueVersion. Rewrite with \`${WRITE}\` in the commit that makes it.`,
]
const ENTRY = /^(\S+) ([0-9a-f]{16}) (\d+)$/

/**
 * A bundled file's `cueVersion`, 0 when it has none as the install copy reads it, and the rest of
 * its content.
 * @param {string} text @returns {{ version: number, body: string }}
 */
function versioned(text) {
  const { cueVersion, ...rest } = JSON.parse(text)
  return { version: typeof cueVersion === 'number' ? cueVersion : 0, body: JSON.stringify(rest) }
}

/**
 * @param {string} root the repository @returns {{ path: string, text: string }[]} every bundled
 *   .json file, its path relative to `root` with forward slashes, sorted by path
 */
function readBundled(root) {
  return BUNDLED_DIRS.flatMap((dir) =>
    readdirSync(join(root, dir), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
      .map((entry) => join(entry.parentPath ?? entry.path, entry.name)),
  )
    .map((file) => ({
      path: relative(root, file).split(sep).join('/'),
      text: readFileSync(file, 'utf8'),
    }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

/**
 * @param {{ path: string, text: string }} file
 * @returns {{ path: string, digest: string, cueVersion: number }}
 */
function entryOf({ path, text }) {
  let parsed
  try {
    parsed = versioned(text)
  } catch (error) {
    throw new Error(`${path}: not valid JSON (${error instanceof Error ? error.message : error})`)
  }
  const digest = createHash('sha256').update(parsed.body).digest('hex').slice(0, 16)
  return { path, digest, cueVersion: parsed.version }
}

/** @param {{ path: string, digest: string, cueVersion: number }[]} entries @returns {string} */
function renderManifest(entries) {
  const lines = entries.map(({ path, digest, cueVersion }) => `${path} ${digest} ${cueVersion}`)
  return [...HEADER, ...lines].join('\n') + '\n'
}

/**
 * @param {string} text the manifest
 * @returns {Map<string, { digest: string, cueVersion: number }>} by path
 */
function parseManifest(text) {
  const recorded = new Map()
  text.split('\n').forEach((line, index) => {
    if (line === '' || HEADER.includes(line)) return
    const match = ENTRY.exec(line)
    if (!match)
      throw new Error(`${MANIFEST} line ${index + 1} is not a path, digest and cueVersion`)
    recorded.set(match[1], { digest: match[2], cueVersion: Number(match[3]) })
  })
  return recorded
}

/**
 * Holds the bundled files to the manifest. `refused` lists the changes a rewrite will not record:
 * content changed without a higher cueVersion, and a cueVersion that fell. `stale` lists the ones
 * it records: a new file, a removed file and a raised cueVersion.
 * @param {Map<string, { digest: string, cueVersion: number }>} recorded
 * @param {{ path: string, digest: string, cueVersion: number }[]} entries
 * @returns {{ refused: string[], stale: string[] }}
 */
function compareManifest(recorded, entries) {
  /** @type {string[]} */
  const refused = []
  /** @type {string[]} */
  const stale = []
  const bundled = new Set(entries.map(({ path }) => path))
  for (const { path, digest, cueVersion } of entries) {
    const before = recorded.get(path)
    if (before === undefined) {
      stale.push(`${path}: not in ${MANIFEST}`)
    } else if (digest !== before.digest && cueVersion <= before.cueVersion) {
      refused.push(
        `${path}: content changed but cueVersion is ${cueVersion}, not above the recorded ${before.cueVersion}`,
      )
    } else if (cueVersion < before.cueVersion) {
      refused.push(`${path}: cueVersion fell from ${before.cueVersion} to ${cueVersion}`)
    } else if (cueVersion > before.cueVersion) {
      stale.push(`${path}: cueVersion rose from ${before.cueVersion} to ${cueVersion}`)
    }
  }
  for (const path of recorded.keys()) {
    if (!bundled.has(path)) stale.push(`${path}: in ${MANIFEST} but not bundled`)
  }
  return { refused, stale }
}

/**
 * Holds the bundled files to the ones the last release shipped, whose installed copies a newer
 * cueVersion replaces. Lists each file whose content differs from the release at the released
 * cueVersion or below, whatever the manifest records.
 * @param {{ path: string, digest: string, cueVersion: number }[]} released
 * @param {{ path: string, digest: string, cueVersion: number }[]} entries
 * @param {string} tag the release @returns {string[]}
 */
function compareRelease(released, entries, tag) {
  const shipped = new Map(released.map((entry) => [entry.path, entry]))
  return entries.flatMap(({ path, digest, cueVersion }) => {
    const before = shipped.get(path)
    if (before === undefined || digest === before.digest || cueVersion > before.cueVersion) {
      return []
    }
    return [
      `${path}: content differs from ${tag} but cueVersion is ${cueVersion}, not above the released ${before.cueVersion}`,
    ]
  })
}

module.exports = {
  BUNDLED_DIRS,
  MANIFEST,
  WRITE,
  readBundled,
  versioned,
  entryOf,
  renderManifest,
  parseManifest,
  compareManifest,
  compareRelease,
}
