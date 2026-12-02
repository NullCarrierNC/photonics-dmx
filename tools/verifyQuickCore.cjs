/**
 * verify:quick's plan: which checks the changed files need, whether they need the full set, and
 * the push gate's checks as the pre-push hook chains them. The CLI in verify-quick.mjs reads git
 * and the hook and runs the plan.
 */

// eslint-disable-next-line @typescript-eslint/no-require-imports -- this file is CommonJS
const { posix } = require('node:path')

/** @typedef {{ status: string, path: string }} Change */
/**
 * @typedef {{
 *   mode: 'quick' | 'full',
 *   reasons: string[],
 *   formatFiles: string[],
 *   lintFiles: string[],
 *   typecheckProjects: string[],
 *   testFiles: string[],
 *   signingTests: string[],
 *   dependencyChecks: boolean,
 *   cueSim: boolean,
 *   cueVersions: boolean,
 *   knip: boolean,
 * }} Plan
 */

const CODE = /\.(?:[cm]?[jt]s|[jt]sx)$/
const FORMATTED = /\.(?:[cm]?[jt]s|[jt]sx|json|md|ya?ml|css)$/

/** The files the lockfile and overrides checks read. */
const DEPENDENCY_INPUTS = /^(?:package(?:-lock)?\.json|tools\/override-reasons\.json)$/

/**
 * Bundled data the cue sim check simulates, the fingerprints it holds the timelines to, the gaps it
 * accepts, and the tools that run the simulation. The source it runs is the import graph of
 * CUE_SIM_ENTRY.
 */
const CUE_SIM_INPUTS =
  /^(?:resources\/|metrics\/cue-sim-(?:fingerprints|known-gaps)\.txt$|tools\/(?:cueSim|cue-sim-))/

/** The module the cue sim check loads, whose imports are the source a timeline depends on. */
const CUE_SIM_ENTRY = 'src/photonics-dmx/sim/CueSimulator.ts'

/** The bundled cue and effect files and the cueVersion manifest that records them. */
const CUE_VERSION_INPUTS = /^(?:resources\/defaults\/node-data\/|metrics\/cue-versions\.txt$)/

/** The knip budget and the configuration and manifest knip reads, beside every code file. */
const KNIP_INPUTS = /^(?:metrics\/knip-budget\.txt|knip\.jsonc?|package\.json)$/

/** The tests that hold every build unsigned, which every run of the quick set runs. */
const SIGNING_TESTS = [
  'src/main/tests/tooling/codeSigningCore.test.ts',
  'src/main/tests/tooling/packageUnsignedCore.test.ts',
]

/** Paths whose effect on the suite a related-tests run cannot follow, each with the reason. */
const FULL_RUN_PATHS = [
  [/^package(?:-lock)?\.json$/, 'dependencies changed'],
  [
    /^(?:jest\.config|electron\.vite\.config|eslint\.config)\.[^/]+$/,
    'build or test configuration',
  ],
  [/^tsconfig[^/]*\.json$/, 'a tsconfig changed'],
  [/^tools\//, 'tooling changed'],
  [/^metrics\/explicit-any-budget\.txt$/, 'the any budget changed'],
  [/^\.husky\//, 'a git hook changed'],
  [/^\.github\//, 'a workflow changed'],
  [/^resources\//, 'bundled data is loaded by path'],
  [/^src\/.+\.json$/, 'test data is loaded by path'],
  [/(?:^|\/)__mocks__\//, 'an automatic mock changed'],
  [/(?:^|\/)jest\.setup\.[jt]s$|^src\/renderer\/src\/tests\/setup\.[jt]s$/, 'Jest setup changed'],
]

/** @param {string} path @returns {boolean} true for a test file or a file under a tests folder */
function isTestPath(path) {
  return /\.(?:test|spec)\.[^/]+$/.test(path) || /(?:^|\/)(?:tests|__tests__)\//.test(path)
}

/**
 * The tsconfig projects a source path compiles under. Tests compile under the test project only,
 * and every source change also runs the test project, since the tests type against it.
 * @param {string} path
 * @returns {string[]}
 */
function projectsFor(path) {
  if (!path.startsWith('src/') || !CODE.test(path)) return []
  if (isTestPath(path)) return ['test']
  if (path.startsWith('src/renderer/')) return ['web', 'test']
  if (path.startsWith('src/main/') || path.startsWith('src/preload/')) {
    return /^src\/preload\/[^/]+\.d\.ts$/.test(path) ? ['node', 'web', 'test'] : ['node', 'test']
  }
  return ['node', 'web', 'test']
}

/** A relative module specifier in an import, an export from, a dynamic import or a require. */
const RELATIVE_IMPORT = /(?:\bfrom|\bimport|\brequire)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g

/**
 * Whether a changed path is one the cue sim check reads: bundled data, the fingerprints, the tools
 * that run the simulation, or the source it runs.
 * @param {string} path
 * @param {Set<string>} cueSimSources the source the cue sim runs, from importClosure(CUE_SIM_ENTRY)
 */
function touchesCueSim(path, cueSimSources) {
  return (CUE_SIM_INPUTS.test(path) && !isTestPath(path)) || cueSimSources.has(path)
}

/**
 * The repository paths a module reaches through relative imports, re-exports and requires, itself
 * included. A specifier resolves to the path with .ts or .tsx, its index.ts, or the path itself.
 * @param {string} entry repository path of the module
 * @param {(path: string) => string | null} readSource a file's text, or null when there is none
 * @returns {Set<string>}
 */
function importClosure(entry, readSource) {
  /** @type {Map<string, string>} */
  const sources = new Map()
  const resolve = (from, specifier) => {
    const base = posix.join(posix.dirname(from), specifier)
    for (const candidate of [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`, base]) {
      if (sources.has(candidate)) return candidate
      const text = readSource(candidate)
      if (text !== null) {
        sources.set(candidate, text)
        return candidate
      }
    }
    return null
  }
  const reached = new Set()
  const pending = [entry]
  const entryText = readSource(entry)
  if (entryText === null) return reached
  sources.set(entry, entryText)
  while (pending.length > 0) {
    const path = pending.pop()
    if (reached.has(path)) continue
    reached.add(path)
    for (const [, specifier] of (sources.get(path) ?? '').matchAll(RELATIVE_IMPORT)) {
      const target = resolve(path, specifier)
      if (target !== null && !reached.has(target)) pending.push(target)
    }
  }
  return reached
}

/**
 * @param {Change[]} changes git name-status rows, status first letter as git prints it
 * @param {Set<string>} cueSimSources the source the cue sim runs, from importClosure(CUE_SIM_ENTRY)
 * @returns {Plan}
 */
function planChecks(changes, cueSimSources) {
  const reasons = []
  for (const { status, path } of changes) {
    for (const [pattern, reason] of FULL_RUN_PATHS) {
      if (pattern.test(path)) reasons.push(`${reason} (${path})`)
    }
    if ((status === 'D' || status === 'R') && path.startsWith('src/')) {
      reasons.push(`a module was deleted or renamed (${path})`)
    }
  }
  // A deleted file and a rename's old path are gone from the tree, so nothing can check them.
  const present = changes
    .filter(({ status }) => status !== 'D' && status !== 'R')
    .map(({ path }) => path)
  const projects = new Set(present.flatMap(projectsFor))
  return {
    mode: reasons.length > 0 ? 'full' : 'quick',
    reasons,
    formatFiles: present.filter((path) => FORMATTED.test(path) && !path.startsWith('docs/')),
    lintFiles: present.filter((path) => CODE.test(path) && !path.startsWith('scripts/')),
    typecheckProjects: ['node', 'web', 'test'].filter((project) => projects.has(project)),
    testFiles: present.filter((path) => path.startsWith('src/') && CODE.test(path)),
    signingTests: SIGNING_TESTS,
    dependencyChecks: changes.some(({ path }) => DEPENDENCY_INPUTS.test(path)),
    cueSim: changes.some(({ path }) => touchesCueSim(path, cueSimSources)),
    cueVersions: changes.some(({ path }) => CUE_VERSION_INPUTS.test(path)),
    knip: changes.some(({ path }) => KNIP_INPUTS.test(path) || CODE.test(path)),
  }
}

/**
 * Parse `git diff --name-status` output. A rename becomes its old path, marked R, and its new path
 * as added, so both halves are planned for.
 * @param {string} text
 * @returns {Change[]}
 */
function parseNameStatus(text) {
  const changes = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    const [status, ...paths] = line.split('\t')
    const kind = status[0]
    if (kind === 'R' || kind === 'C') {
      if (kind === 'R') changes.push({ status: 'R', path: paths[0] })
      changes.push({ status: 'A', path: paths[1] })
    } else {
      changes.push({ status: kind, path: paths[0] })
    }
  }
  return changes
}

/** @typedef {{ name: string, command: string, args: string[], note?: string }} Step */

/** The hook's feed of the refs being pushed, which a check outside a push does not have. */
const PUSHED_FEED = /^printf\s+'%s\\n'\s+"\$pushed"\s*\|\s*/

/**
 * The checks a push runs, read from the pre-push hook's `&&` chain. A check fed the refs being
 * pushed either runs without them or, when they are all it reads, is skipped with the reason.
 * @param {string} hookText the pre-push hook
 * @returns {{ steps: Step[], skipped: Array<{ name: string, reason: string }> }}
 */
function pushGateSteps(hookText) {
  const chain = hookText
    .split('\n')
    .filter((line) => line.includes('&&') && !line.trim().startsWith('#'))
    .join(' && ')
  /** @type {Step[]} */
  const steps = []
  /** @type {Array<{ name: string, reason: string }>} */
  const skipped = []
  for (const segment of chain.split('&&')) {
    const fed = PUSHED_FEED.test(segment.trim())
    const [command, ...args] = segment.trim().replace(PUSHED_FEED, '').split(/\s+/)
    if (!command) continue
    const name = [command, ...args].join(' ')
    if (!fed) {
      steps.push({ name, command, args })
    } else if (args.includes('--pushed')) {
      const kept = args.filter((arg) => arg !== '--pushed')
      const trimmed = kept[kept.length - 1] === '--' ? kept.slice(0, -1) : kept
      steps.push({
        name: [command, ...trimmed].join(' '),
        command,
        args: trimmed,
        note: 'run over the working tree, without the refs of a push',
      })
    } else {
      skipped.push({ name, reason: 'it reads the refs of a push from stdin' })
    }
  }
  return { steps, skipped }
}

module.exports = {
  CUE_SIM_ENTRY,
  importClosure,
  planChecks,
  parseNameStatus,
  projectsFor,
  pushGateSteps,
  touchesCueSim,
}
