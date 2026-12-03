/**
 * Holds every bundled cue's simulated timeline, on the fixed rig and on each small rig, to
 * metrics/cue-sim-fingerprints.txt, a cue new since the base to lighting something, a lighting cue
 * to showing on each small rig the rows and colours its fixed run shows, apart from the gaps
 * metrics/cue-sim-known-gaps.txt lists, and every changed bundled file to a higher cueVersion, with
 * the rules in cueSimCore.cjs. `--pushed` reads the refs of a push from stdin, CI names its base in
 * `CUE_VERSION_BASE_REF`, and `--write` rewrites the fingerprint list from the fixed runs alone.
 * `--staged` checks only the cueVersion of the staged bundled files. With `--pushed` the cues are
 * simulated only when a pushed commit changes a path the simulation reads, as touchesCueSim in
 * verifyQuickCore.cjs decides.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const {
  DOMAINS,
  cuesInLibrary,
  motionCuesInLibrary,
  reduceTimeline,
  fingerprintOf,
  renderList,
  parseList,
  compareFingerprints,
  describeMove,
  darkNewCueProblems,
  smallRigRuns,
  cueColours,
  smallRigProblems,
  parseKnownGaps,
  compareGaps,
  cueVersionProblems,
  cueVersionBases,
  priorCopy,
  fingerprintMergeProblems,
} = require('./cueSimCore.cjs')
const { readPushedFeed } = require('./coverageThresholdCore.cjs')
const { runCues } = require('./cueSimWatchdog.cjs')
const { CUE_SIM_ENTRY, importClosure, touchesCueSim } = require('./verifyQuickCore.cjs')

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const LIST = 'metrics/cue-sim-fingerprints.txt'
const KNOWN_GAPS = 'metrics/cue-sim-known-gaps.txt'
const NODE_DATA = 'resources/defaults/node-data'
const WRITE = 'npm run cue-sim:check -- --write'
const STAGED = process.argv.includes('--staged')
const PUSHED = process.argv.includes('--pushed')
const WRITING = process.argv.includes('--write')
/** A cue runs in well under a second, so one past this is stuck. */
const CUE_TIMEOUT_MS = 30_000
/** Loading the simulator compiles the engine through ts-node. */
const START_TIMEOUT_MS = 180_000
/** Merges on the published history that record their own fingerprints, made before the rule. */
const ACCEPTED_MERGES = new Set([
  'd0e686a4ff121089c38f09b6347e96286400a05c',
  '19c9392dbcaf2c62ae9c82624a879e4aa2740924',
])

/** @param {string[]} args @returns {string | null} git's output, or null when git fails */
function git(args) {
  try {
    return execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 64 * 1024 * 1024,
    })
  } catch {
    return null
  }
}

/**
 * @param {string} ref a branch, `refs/heads/` ref or HEAD
 * @returns {string | null} the ref it tracks
 */
function upstreamOf(ref) {
  const name = `${ref.replace(/^refs\/heads\//, '')}@{upstream}`
  return git(['rev-parse', '--abbrev-ref', name])?.trim() || null
}

/** @param {string | null} base @param {string} tip @param {string} path */
function lastChange(base, tip, path) {
  const range = base === null ? tip : `${base}..${tip}`
  return git(['log', '-1', '--format=%H', range, '--', path])?.trim() || null
}

/** @param {string} commit */
function parentOf(commit) {
  return git(['rev-parse', '--verify', '--quiet', `${commit}^1`])?.trim() || null
}

/** @param {string} ref @param {string} path */
function contentAt(ref, path) {
  return git(['show', `${ref}:${path}`])
}

/** @returns {string[] | null} the bundled files the index changes from HEAD, or null on failure */
function stagedFiles() {
  const listed = git(['diff', '--cached', '--name-only', '--no-renames', '--', NODE_DATA])
  return listed === null ? null : listed.split('\n').filter((line) => line.endsWith('.json'))
}

/**
 * @param {string[] | null} staged the files a staged check holds, as the index has them, or null
 *   to hold every changed file as the working tree or a pushed commit has it
 * @returns {{ bases: object[], baseProblems: string[], versionProblems: string[] }} the bases the
 *   guard compares with, those it could not, and bundled files changed since a base without a
 *   cueVersion bump
 */
function checkCueVersions(staged) {
  const feed = PUSHED ? readPushedFeed(readFileSync(0, 'utf8')) : null
  const {
    bases,
    problems: baseProblems,
    notes,
  } = cueVersionBases({
    pushed: feed?.refs ?? null,
    staged: staged !== null,
    namedBase: staged ? undefined : process.env.CUE_VERSION_BASE_REF,
    hasCommit: (sha) => git(['cat-file', '-e', `${sha}^{commit}`]) !== null,
    upstreamOf,
    mergeBase: (commit, other) => git(['merge-base', commit, other])?.trim() || null,
    commitOf: (ref) => git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])?.trim() || null,
    releaseBefore: (commit) =>
      git(['describe', '--tags', '--abbrev=0', '--match', 'v*', `${commit}^`])?.trim() || null,
  })
  for (const note of notes) console.log(note)
  if (feed?.problem) baseProblems.push(feed.problem)
  /** @type {string[]} */
  const versionProblems = []
  for (const versionBase of bases) {
    const { commit, base, against } = versionBase
    const what = staged ? 'the staged changes' : versionBase.what
    const diff = git(['diff', '--name-only', base, ...(commit ? [commit] : []), '--', NODE_DATA])
    if (diff === null) {
      baseProblems.push(`${what}: git could not diff it against ${against} (${base.slice(0, 8)})`)
      continue
    }
    const changed = diff.split('\n').filter((line) => line.endsWith('.json'))
    for (const path of staged ?? changed) {
      const current = commit
        ? git(['show', `${commit}:${path}`])
        : staged
          ? git(['show', `:${path}`])
          : existsSync(join(root, path))
            ? readFileSync(join(root, path), 'utf8')
            : null
      const atBase = git(['show', `${base}:${path}`])
      const prior =
        atBase === null && current !== null
          ? priorCopy({ path, base, commit, current, lastChange, parentOf, contentAt })
          : null
      const file = { path, base: prior?.content ?? atBase, current }
      const held = prior
        ? `its copy at ${prior.at.slice(0, 8)}, which ${against} does not hold`
        : `${against} (${base.slice(0, 8)})`
      for (const problem of cueVersionProblems([file])) {
        versionProblems.push(`${what}: ${problem}, against ${held}`)
      }
    }
  }
  return { bases, baseProblems, versionProblems }
}

/** @param {string} base @param {string | null} commit */
function mergesIn(base, commit) {
  const listed = git(['rev-list', '--merges', '--parents', `${base}..${commit ?? 'HEAD'}`])
  if (listed === null) return null
  return listed
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => {
      const [sha, ...parents] = line.trim().split(' ')
      return { sha, parents }
    })
}

/** @returns {Array<{ domain: string, file: string, library: object }>} each bundled cue library */
function bundledLibraries() {
  return DOMAINS.flatMap((/** @type {string} */ domain) => {
    const dir = join(root, NODE_DATA, 'cues', domain)
    return readdirSync(dir)
      .filter((file) => file.endsWith('.json'))
      .sort()
      .map((file) => ({ domain, file, library: JSON.parse(readFileSync(join(dir, file), 'utf8')) }))
  })
}

const staged = STAGED ? stagedFiles() : null
if (STAGED && staged === null) {
  console.error('the staged changes: git could not list them')
  process.exit(1)
}
if (staged?.length === 0) process.exit(0)
const { bases, baseProblems, versionProblems } = checkCueVersions(staged)
const mergeProblems = STAGED
  ? []
  : fingerprintMergeProblems({
      bases,
      mergesIn,
      remergeTouchesList: (merge) => {
        const diff = git(['show', '--remerge-diff', '--format=', merge, '--', LIST])
        return diff === null ? null : diff.trim() !== ''
      },
      listAt: (commit) => git(['show', `${commit}:${LIST}`]),
      accepted: ACCEPTED_MERGES,
    })
for (const problem of [...baseProblems, ...versionProblems, ...mergeProblems]) {
  console.error(problem)
}
if (versionProblems.length > 0) {
  console.error('Raise the top-level cueVersion of each file, or installs keep their old copy.')
}
if (mergeProblems.length > 0) {
  console.error(
    `Keep one parent's list in the merge and re-record the fingerprints in a commit after it: ${WRITE}`,
  )
}
if (baseProblems.length + versionProblems.length + mergeProblems.length > 0) process.exit(1)
const held = [...new Set(bases.map(({ against }) => against))].join(', ')
console.log(`Cue versions: no bundled file changed without a bump against ${held}`)
if (STAGED) process.exit(0)

/** Whether a pushed commit changes a path the simulation reads, or git cannot say. */
function pushChangesCueSimInputs() {
  /** @param {string} path @returns {string | null} */
  const readSource = (path) => {
    const file = join(root, path)
    return existsSync(file) && statSync(file).isFile() ? readFileSync(file, 'utf8') : null
  }
  const sources = importClosure(CUE_SIM_ENTRY, readSource)
  return bases.some(({ base, commit }) => {
    const diff = git(['diff', '--name-only', '--no-renames', base, ...(commit ? [commit] : [])])
    if (diff === null) return true
    return diff.split('\n').some((path) => path !== '' && touchesCueSim(path, sources))
  })
}
if (PUSHED && !WRITING && !pushChangesCueSimInputs()) {
  console.log(
    'Cue timelines: no pushed commit changes a cue file or the source the simulation runs',
  )
  process.exit(0)
}

const libraries = bundledLibraries()
const cues = libraries.flatMap(({ domain, file, library }) => [
  ...cuesInLibrary(domain, file, library),
  ...motionCuesInLibrary(domain, file, library),
])
const runs = [...cues, ...smallRigRuns(cues)]
const results = await runCues({
  workerPath: require.resolve('./cue-sim-worker.cjs'),
  cues: runs,
  cueTimeoutMs: CUE_TIMEOUT_MS,
  startTimeoutMs: START_TIMEOUT_MS,
})

const failed = results.filter(({ outcome }) => outcome !== 'done')
if (failed.length > 0) {
  for (const { key, outcome, message } of failed) console.error(`${key} ${outcome}: ${message}`)
  console.error('Every bundled cue must simulate to the end.')
  process.exit(1)
}

/** @type {Map<string, ReturnType<typeof reduceTimeline>>} */
const reduced = new Map(results.map(({ key, value }) => [key, reduceTimeline(value)]))
const actual = new Map(runs.map(({ key }) => [key, fingerprintOf(reduced.get(key))]))

if (WRITING) {
  writeFileSync(join(root, LIST), renderList(actual), 'utf8')
  console.log(`Wrote ${LIST} with ${actual.size} cues`)
  process.exit(0)
}

if (!existsSync(join(root, LIST))) {
  console.error(`Missing ${LIST}. Generate it with: ${WRITE}`)
  process.exit(1)
}
const committed = parseList(readFileSync(join(root, LIST), 'utf8'))
if (!committed.settingsMatch || committed.malformed.length > 0) {
  for (const line of committed.malformed) console.error(`Unparseable entry: ${line}`)
  if (!committed.settingsMatch) {
    console.error(`${LIST} was recorded with other simulation settings.`)
  }
  console.error(`Rewrite it with: ${WRITE}`)
  process.exit(1)
}

const { moved, added, missing } = compareFingerprints(committed.entries, actual)
if (moved.length + added.length + missing.length > 0) {
  for (const key of moved) {
    for (const line of describeMove(
      key,
      committed.entries.get(key),
      actual.get(key),
      reduced.get(key),
    )) {
      console.error(line)
    }
  }
  for (const key of added) console.error(`${key}: a bundled cue the list does not hold`)
  for (const key of missing) console.error(`${key}: listed, but no longer bundled`)
  console.error(
    `Cue timelines moved. If the change is intended, rewrite the list in the same commit, or after a merge in a commit of its own: ${WRITE}`,
  )
  process.exit(1)
}

const darkProblems = darkNewCueProblems({
  cues,
  reduced,
  bases: bases.map(({ base, against }) => {
    const list = git(['show', `${base}:${LIST}`])
    return { against, keys: new Set(list === null ? [] : parseList(list).entries.keys()) }
  }),
})
if (darkProblems.length > 0) {
  for (const problem of darkProblems) console.error(problem)
  console.error(
    'A new cue must light something in its fixed run. Give it steps in CUE_SCENARIOS that drive it, or add its cue type to DARK_BY_DESIGN in tools/cueSimCore.cjs when it lights nothing alone by design.',
  )
  process.exit(1)
}

const colours = new Map(
  libraries.flatMap(({ domain, file, library }) => cueColours(domain, file, library)),
)
const known = parseKnownGaps(
  existsSync(join(root, KNOWN_GAPS)) ? readFileSync(join(root, KNOWN_GAPS), 'utf8') : '',
)
const { unlisted, fixed } = compareGaps(smallRigProblems({ cues, reduced, colours }), known.gaps)
for (const line of known.malformed) console.error(`${KNOWN_GAPS}: unparseable line: ${line}`)
for (const { message } of unlisted) console.error(message)
for (const gap of fixed) console.error(`${gap}: listed in ${KNOWN_GAPS}, but no longer shows`)
if (unlisted.length > 0) {
  console.error(
    `A lighting cue must show on each rig in SMALL_RIGS the rows and the colours its fixed run shows. Fix the cue, or add what it leaves out by design to SMALL_RIG_BY_DESIGN in tools/cueSimCore.cjs. A gap to fix later goes in ${KNOWN_GAPS}:`,
  )
  for (const { gap } of unlisted) console.error(`  ${gap}`)
}
if (fixed.length > 0) console.error(`Remove each line that no longer shows from ${KNOWN_GAPS}.`)
if (known.malformed.length + unlisted.length + fixed.length > 0) process.exit(1)

console.log(
  `Cue sim: ${actual.size} bundled cue timelines match ${LIST}, and every lighting cue shows its rows and colours on the small rigs, apart from ${known.gaps.size} known gaps`,
)
