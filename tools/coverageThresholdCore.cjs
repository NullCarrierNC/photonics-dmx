/**
 * The coverage ratchet's pure core: what an evaluated Jest config and the Jest command lines around
 * it measure and run, and each way they loosen against a base. The CLI in
 * coverage-threshold-check.mjs owns git, the files, evaluating jest.config.js and the exit code.
 */
// eslint-disable-next-line @typescript-eslint/no-require-imports -- this file is CommonJS
const { posix } = require('node:path')
// eslint-disable-next-line @typescript-eslint/no-require-imports -- this file is CommonJS
const ts = require('typescript')
// eslint-disable-next-line @typescript-eslint/no-require-imports -- this file is CommonJS
const { createRequire } = require('node:module')
// eslint-disable-next-line @typescript-eslint/no-require-imports -- this file is CommonJS
const { isDeepStrictEqual } = require('node:util')

/** js-yaml, the loader the other tooling cores read YAML with. */
// eslint-disable-next-line @typescript-eslint/no-require-imports -- this file is CommonJS
const yaml = require('js-yaml')

/**
 * Jest's command line options as its own parser reads them, from the jest-cli that jest runs.
 * @type {Record<string, { type?: string, alias?: string | string[] }>}
 */
const JEST_OPTIONS = createRequire(require.resolve('jest'))('jest-cli').yargsOptions

/** What Jest leaves out of coverage when a config names nothing. */
const DEFAULT_IGNORE_PATTERNS = ['/node_modules/']
/** The test files Jest runs when a config sets neither testMatch nor testRegex. */
const DEFAULT_TEST_MATCH = [
  '**/__tests__/**/*.?([mc])[jt]s?(x)',
  '**/?(*.)+(spec|test).?([mc])[jt]s?(x)',
]
/** Where Jest looks for tests when a config names no roots. */
const DEFAULT_ROOTS = ['<rootDir>']
/** The coverage provider Jest uses when a config names none. */
const DEFAULT_COVERAGE_PROVIDER = 'babel'

/**
 * @typedef {{
 *   thresholds: Map<string, number>,
 *   collectFrom: string[] | null,
 *   ignorePatterns: string[],
 * }} CoverageSettings
 */

/**
 * The config and each inline project, since a project can carry its own coverage settings.
 * @param {Record<string, unknown>} config
 * @returns {Array<Record<string, unknown>>}
 */
function scopesOf(config) {
  const projects = Array.isArray(config.projects) ? config.projects : []
  return [config, ...projects.filter((project) => project !== null && typeof project === 'object')]
}

/**
 * @param {unknown} value
 * @returns {string[]}
 */
function stringsIn(value) {
  return Array.isArray(value) ? value.filter((entry) => typeof entry === 'string') : []
}

/**
 * @param {Record<string, unknown> | null | undefined} config an evaluated Jest config
 * @returns {Map<string, Map<string, number>>} each coverageThreshold key's floors by metric
 */
function thresholdsByPath(config) {
  /** @type {Map<string, Map<string, number>>} */
  const byPath = new Map()
  for (const [path, metrics] of Object.entries(config?.coverageThreshold ?? {})) {
    const floors = Object.entries(metrics ?? {}).filter(([, value]) => typeof value === 'number')
    byPath.set(path, new Map(floors))
  }
  return byPath
}

/**
 * @param {Record<string, unknown> | null | undefined} config an evaluated Jest config
 * @returns {CoverageSettings} every threshold by `<path> <metric>`, the collectCoverageFrom
 *   entries across the config and its projects (null when none sets any), and the ignore patterns
 *   across them with Jest's default included
 */
function coverageSettings(config) {
  const scopes = scopesOf(config ?? {})

  /** @type {Map<string, number>} */
  const thresholds = new Map()
  for (const [path, metrics] of thresholdsByPath(config)) {
    for (const [metric, value] of metrics) thresholds.set(`${path} ${metric}`, value)
  }

  const collecting = scopes.filter((scope) => Array.isArray(scope.collectCoverageFrom))
  const collectFrom =
    collecting.length === 0
      ? null
      : [...new Set(collecting.flatMap((scope) => stringsIn(scope.collectCoverageFrom)))]

  const ignorePatterns = [
    ...new Set([
      ...DEFAULT_IGNORE_PATTERNS,
      ...scopes.flatMap((scope) => stringsIn(scope.coveragePathIgnorePatterns)),
    ]),
  ]

  return { thresholds, collectFrom, ignorePatterns }
}

/**
 * @param {Record<string, unknown> | null | undefined} current the evaluated config being checked
 * @param {Record<string, unknown> | null | undefined} base the evaluated config it may not loosen,
 *   or null when there is nothing to compare with
 * @returns {string[]} one line per threshold set lower or dropped, per new threshold key below the
 *   base's global floors, per collectCoverageFrom entry dropped, per exclusion added to
 *   collectCoverageFrom, per ignore pattern added, for a coverage provider other than the base's,
 *   and per change that stops a test running or narrows the run
 */
function loosenedCoverage(current, base) {
  if (!base) return []
  const now = coverageSettings(current)
  const then = coverageSettings(base)
  /** @type {string[]} */
  const loosened = []

  for (const [key, floor] of then.thresholds) {
    const value = now.thresholds.get(key)
    if (value === undefined) {
      loosened.push(`${key} threshold is gone, and the base sets ${floor}`)
    } else if (value < floor) {
      loosened.push(`${key} threshold ${value} is below the base ${floor}`)
    }
  }

  loosened.push(...addedThresholdKeys(current, base))

  const collected = now.collectFrom ?? []
  for (const entry of then.collectFrom ?? []) {
    if (!collected.includes(entry)) {
      loosened.push(`collectCoverageFrom drops '${entry}'`)
    }
  }
  for (const entry of collected) {
    if (entry.startsWith('!') && !(then.collectFrom ?? []).includes(entry)) {
      loosened.push(`collectCoverageFrom adds the exclusion '${entry}'`)
    }
  }

  for (const pattern of now.ignorePatterns) {
    if (!then.ignorePatterns.includes(pattern)) {
      loosened.push(`coveragePathIgnorePatterns adds '${pattern}'`)
    }
  }

  const provider = current?.coverageProvider ?? DEFAULT_COVERAGE_PROVIDER
  const baseProvider = base.coverageProvider ?? DEFAULT_COVERAGE_PROVIDER
  if (provider !== baseProvider) {
    loosened.push(`coverageProvider ${provider} differs from the base ${baseProvider}`)
  }

  return [...loosened, ...narrowedTests(current ?? {}, base), ...narrowedRun(current ?? {}, base)]
}

/**
 * Jest holds a file a path or glob threshold matches to that key alone and takes it out of the
 * global total, so a key the base does not have needs every global floor the base sets.
 * @param {Record<string, unknown> | null | undefined} current
 * @param {Record<string, unknown>} base
 * @returns {string[]} one line per global metric a new key leaves unset or sets lower
 */
function addedThresholdKeys(current, base) {
  const then = thresholdsByPath(base)
  const globalFloors = then.get('global') ?? new Map()
  /** @type {string[]} */
  const lines = []
  for (const [path, floors] of thresholdsByPath(current)) {
    if (path === 'global' || then.has(path)) continue
    for (const [metric, floor] of globalFloors) {
      const value = floors.get(metric)
      if (value === undefined) {
        lines.push(`${path} sets no ${metric} threshold, and the base's global sets ${floor}`)
      } else if (value < floor) {
        lines.push(`${path} ${metric} threshold ${value} is below the base's global ${floor}`)
      }
    }
  }
  return lines
}

/**
 * Top-level options that run some of the tests or none, whichever tests the projects select: a
 * name filter, only changed, failed or related tests, a filter module, or listing tests in place of
 * running them.
 */
const RUN_NARROWING = [
  'testNamePattern',
  'onlyChanged',
  'onlyFailures',
  'lastCommit',
  'changedFilesWithAncestor',
  'changedSince',
  'findRelatedTests',
  'filter',
  'listTests',
  'collectTests',
  'watch',
]

/**
 * @param {Record<string, unknown>} current
 * @param {Record<string, unknown>} base
 * @returns {string[]} one line per run-narrowing option the config sets to a value the base does
 *   not have
 */
function narrowedRun(current, base) {
  return RUN_NARROWING.filter((key) => current[key] && current[key] !== base[key]).map((key) => {
    const value = current[key]
    return `${key} is set to ${typeof value === 'string' ? `'${value}'` : String(value)}`
  })
}

/**
 * @param {unknown} value a string or a list of strings, as testRegex takes
 * @returns {string[]}
 */
function stringOrStrings(value) {
  return typeof value === 'string' ? [value] : stringsIn(value)
}

/**
 * @param {Record<string, unknown>} project an inline project or the config itself
 * @param {number} index its place in the projects list
 * @returns {string} the name a project is reported under
 */
function projectName(project, index) {
  const name = project.displayName
  if (typeof name === 'string') return name
  if (name !== null && typeof name === 'object' && typeof name.name === 'string') return name.name
  return `project ${index + 1}`
}

/**
 * The scopes whose settings decide which tests run. A config with projects runs only its projects,
 * and Jest reads no test selection from the top level then.
 * @param {Record<string, unknown>} config an evaluated Jest config
 * @returns {Map<string, Record<string, unknown>>} each project by name, a project given as a path
 *   under that path, or the config itself under '' when it has no projects
 */
function testScopesOf(config) {
  const projects = Array.isArray(config.projects) ? config.projects : []
  if (projects.length === 0) return new Map([['', config]])
  /** @type {Map<string, Record<string, unknown>>} */
  const scopes = new Map()
  projects.forEach((project, index) => {
    if (typeof project === 'string') scopes.set(project, {})
    else if (project !== null && typeof project === 'object') {
      scopes.set(projectName(project, index), project)
    }
  })
  return scopes
}

/**
 * @typedef {{
 *   ignore: string[],
 *   modules: string[],
 *   regex: string[],
 *   match: string[],
 *   roots: string[],
 * }} TestSelection
 */

/**
 * @param {Record<string, unknown>} scope
 * @returns {TestSelection} which test files the scope runs, with Jest's defaults filled in. A
 *   module path ignore pattern hides a test file from Jest as it hides any module.
 */
function testSelection(scope) {
  const regex = stringOrStrings(scope.testRegex)
  const match = stringOrStrings(scope.testMatch)
  return {
    ignore: Array.isArray(scope.testPathIgnorePatterns)
      ? stringsIn(scope.testPathIgnorePatterns)
      : DEFAULT_IGNORE_PATTERNS,
    modules: stringsIn(scope.modulePathIgnorePatterns),
    regex,
    match: match.length > 0 || regex.length > 0 ? match : DEFAULT_TEST_MATCH,
    roots: Array.isArray(scope.roots) ? stringsIn(scope.roots) : DEFAULT_ROOTS,
  }
}

/**
 * The settings that decide which tests run, since a test that stops running stops counting toward
 * coverage. A root is kept when a root that holds it remains.
 * @param {Record<string, unknown>} current
 * @param {Record<string, unknown>} base
 * @returns {string[]} one line per project dropped, test or module path ignore pattern added,
 *   testRegex or testMatch entry dropped and root dropped
 */
function narrowedTests(current, base) {
  const now = testScopesOf(current)
  const then = testScopesOf(base)
  /** @type {string[]} */
  const lines = []
  for (const [name, baseScope] of then) {
    if (now.has(name)) continue
    // Moving to or from projects renames the scopes, so the tests are compared across them all.
    if (name === '' || now.has('')) lines.push(...narrowedAcross(baseScope, now))
    else lines.push(`projects drops '${name}'`)
  }
  for (const [name, baseScope] of then) {
    const currentScope = now.get(name)
    if (currentScope === undefined) continue
    const prefix = name === '' ? '' : `${name}: `
    const was = testSelection(baseScope)
    const is = testSelection(currentScope)
    for (const pattern of is.ignore) {
      if (!was.ignore.includes(pattern)) {
        lines.push(`${prefix}testPathIgnorePatterns adds '${pattern}'`)
      }
    }
    lines.push(...addedModuleIgnores(was, is, prefix))
    for (const [key, field] of [
      ['testRegex', 'regex'],
      ['testMatch', 'match'],
    ]) {
      for (const entry of was[field]) {
        if (!is[field].includes(entry)) lines.push(`${prefix}${key} drops '${entry}'`)
      }
    }
    for (const root of was.roots) {
      if (!is.roots.some((kept) => root === kept || root.startsWith(`${kept}/`))) {
        lines.push(`${prefix}roots drops '${root}'`)
      }
    }
  }
  return lines
}

/**
 * @param {TestSelection} was
 * @param {TestSelection} is
 * @param {string} prefix the scope a line is reported under
 * @returns {string[]} one line per module path ignore pattern `is` adds
 */
function addedModuleIgnores(was, is, prefix) {
  return is.modules
    .filter((pattern) => !was.modules.includes(pattern))
    .map((pattern) => `${prefix}modulePathIgnorePatterns adds '${pattern}'`)
}

/** @param {string} pattern @returns {boolean} whether a regex matches only its own text */
const isLiteral = (pattern) => !/[.*+?^${}()|[\]\\]/.test(pattern)

/**
 * @param {string} root
 * @param {string} kept
 * @returns {boolean} whether `kept` is `root` or a folder that holds it
 */
const holds = (kept, root) => root === kept || root.startsWith(`${kept}/`)

/**
 * The base scope's tests against a set of scopes that replaced it. Each base root needs one scope
 * that holds it with every testRegex and testMatch entry. A test path ignore pattern that scope
 * adds only counts when it is not exactly the folder of another scope that runs those tests with
 * the base's selection and no added ignores. A module path ignore pattern counts in any scope that
 * runs some of a base root's tests.
 * @param {Record<string, unknown>} baseScope
 * @param {Map<string, Record<string, unknown>>} scopes
 * @returns {string[]} the lines for the first scope holding a root, or `roots drops` when none
 *   does, and the module path ignore patterns added
 */
function narrowedAcross(baseScope, scopes) {
  const was = testSelection(baseScope)
  const named = [...scopes].map(([name, scope]) => ({ name, is: testSelection(scope) }))
  const keepsEntries = (/** @type {TestSelection} */ is) =>
    was.regex.every((entry) => is.regex.includes(entry)) &&
    was.match.every((entry) => is.match.includes(entry))
  const runsAsBase = named.filter(
    ({ is }) =>
      keepsEntries(is) &&
      is.ignore.every((pattern) => was.ignore.includes(pattern)) &&
      is.modules.every((pattern) => was.modules.includes(pattern)),
  )

  /** @type {string[]} */
  const lines = []
  for (const root of was.roots) {
    const holding = named.filter(({ is }) => is.roots.some((kept) => holds(kept, root)))
    if (holding.length === 0) {
      lines.push(`roots drops '${root}'`)
      continue
    }
    const problems = holding.map(({ name, is }) => {
      const prefix = name === '' ? '' : `${name}: `
      /** @type {string[]} */
      const found = []
      for (const [key, field] of [
        ['testRegex', 'regex'],
        ['testMatch', 'match'],
      ]) {
        for (const entry of was[field]) {
          if (!is[field].includes(entry)) found.push(`${prefix}${key} drops '${entry}'`)
        }
      }
      for (const pattern of is.ignore) {
        if (was.ignore.includes(pattern)) continue
        const coveredElsewhere =
          isLiteral(pattern) &&
          runsAsBase.some(
            (other) =>
              other.name !== name &&
              other.is.roots.some(
                (otherRoot) => pattern === `${otherRoot}/` && holds(root, otherRoot),
              ),
          )
        if (!coveredElsewhere) found.push(`${prefix}testPathIgnorePatterns adds '${pattern}'`)
      }
      return found
    })
    if (!problems.some((found) => found.length === 0)) lines.push(...problems[0])
  }
  for (const { name, is } of named) {
    const overlaps = was.roots.some((root) =>
      is.roots.some((kept) => holds(kept, root) || holds(root, kept)),
    )
    if (overlaps) lines.push(...addedModuleIgnores(was, is, name === '' ? '' : `${name}: `))
  }
  return [...new Set(lines)]
}

/**
 * @typedef {{
 *   globalConfig: Record<string, unknown>,
 *   configs: Array<Record<string, unknown>>,
 * }} NormalizedConfig
 *   A config as Jest normalizes it, the form `jest --showConfig` prints.
 */

/** The normalized settings the guard reads, global and for each project. */
const GLOBAL_SETTINGS = ['coverageThreshold', 'collectCoverageFrom', 'coverageProvider']
const PROJECT_SETTINGS = [
  'displayName',
  'roots',
  'testRegex',
  'testMatch',
  'testPathIgnorePatterns',
  'modulePathIgnorePatterns',
  'coveragePathIgnorePatterns',
]

/**
 * A config can read the process that loads it, so the guard's own evaluation is held to the one
 * Jest makes when it runs coverage.
 * @param {NormalizedConfig} guard the config as the guard's own process evaluates it
 * @param {NormalizedConfig} jest the config as `jest --coverage --showConfig` prints it
 * @returns {string[]} one line per setting the two read differently
 */
function jestViewProblems(guard, jest) {
  const show = (/** @type {unknown} */ value) => JSON.stringify(value) ?? 'nothing'
  /** @type {string[]} */
  const lines = []
  const differ = (
    /** @type {string} */ what,
    /** @type {unknown} */ is,
    /** @type {unknown} */ was,
  ) => {
    if (!isDeepStrictEqual(is, was)) {
      lines.push(`${what} is ${show(is)} under Jest, and ${show(was)} as the guard reads it`)
    }
  }
  for (const key of [...GLOBAL_SETTINGS, ...RUN_NARROWING]) {
    differ(key, jest.globalConfig[key], guard.globalConfig[key])
  }
  if (jest.configs.length !== guard.configs.length) {
    differ('the project count', jest.configs.length, guard.configs.length)
    return lines
  }
  jest.configs.forEach((project, index) => {
    for (const key of PROJECT_SETTINGS) {
      differ(`project ${index + 1} ${key}`, project[key], guard.configs[index][key])
    }
  })
  return lines
}

/**
 * @param {string | null | undefined} sha
 * @returns {boolean} true for the all-zero id git gives a ref that does not exist, or no id at all
 */
function isMissingCommit(sha) {
  return !sha || /^0+$/.test(sha)
}

/**
 * @typedef {{ localRef: string, localSha: string, remoteRef: string, remoteSha: string }} PushedRef
 */

/**
 * The refs a pre-push hook is given on stdin, one `<local ref> <local sha> <remote ref> <remote
 * sha>` line each, and a problem when the feed holds no such line at all. A line that deletes a
 * remote ref pushes nothing, so it is left out, and a feed of deletions alone pushes no ref.
 * @param {string} text
 * @returns {{ refs: PushedRef[], problem: string | null }}
 */
function readPushedFeed(text) {
  /** @type {PushedRef[]} */
  const refs = []
  let lines = 0
  for (const line of text.split(/\r?\n/)) {
    const fields = line.trim().split(/\s+/)
    if (fields.length !== 4) continue
    lines += 1
    const [localRef, localSha, remoteRef, remoteSha] = fields
    if (isMissingCommit(localSha)) continue
    refs.push({ localRef, localSha, remoteRef, remoteSha })
  }
  return {
    refs,
    problem:
      lines > 0
        ? null
        : 'the push on stdin holds no `<local ref> <local sha> <remote ref> <remote sha>` line to check',
  }
}

/**
 * @param {string} ref a pushed ref
 * @returns {boolean} true for a release tag, which CI holds to the release before it
 */
function isReleaseTag(ref) {
  return ref.startsWith('refs/tags/v')
}

/**
 * @typedef {{
 *   mergeBase: (commit: string, other: string) => string | null,
 *   commitOf: (ref: string) => string | null,
 *   releaseBefore: (commit: string) => string | null,
 * }} ReleaseBaseReaders
 *   `releaseBefore` names the last release tag before `commit`, or null when there is none
 * @typedef {ReleaseBaseReaders & {
 *   named: string,
 *   variable: string,
 *   hasCommit: (sha: string) => boolean,
 * }} NamedBaseInput
 *   `named` is the commit CI names in the environment variable `variable`
 */

/**
 * The bases a tag or a new branch at `head` is held to: the release tag before it, and where it
 * meets development when it is not on development. A null base is one not found.
 * @param {ReleaseBaseReaders & { head: string, name: string }} input `name` is how `head` reads
 *   in a base's description
 * @returns {Array<{ base: string | null, against: string }>}
 */
function releaseBases({ head, name, mergeBase, commitOf, releaseBefore }) {
  const bases = []
  const mainline = mergeBase(head, 'development') ?? mergeBase(head, 'origin/development')
  if (mainline !== null && mainline !== commitOf(head)) {
    bases.push({ base: mainline, against: `where ${name} meets development` })
  }
  const release = releaseBefore(head)
  const releaseBase = release === null ? null : commitOf(release)
  if (releaseBase !== null || bases.length === 0) {
    bases.push({
      base: releaseBase,
      against: `the release before ${name}${release ? ` (${release})` : ''}`,
    })
  }
  return bases
}

/** Where a branch meets the mainline once its upstream holds nothing for it. */
const MAINLINE = ['development', 'origin/development']

/**
 * @typedef {ReleaseBaseReaders & {
 *   head: string,
 *   name: string,
 *   upstream: string | null,
 * }} BranchInput
 *   `upstream` is the ref the branch tracks, or null, and `name` is how `head` reads in a base's
 *   description
 */

/**
 * Where `head` meets its upstream, then development, then origin/development, at a commit other
 * than `head`. A commit equal to `head` holds nothing, so it is never a base.
 * @param {BranchInput} input
 * @returns {{ base: string, against: string } | null} null when every ref meets it at `head` or
 *   none resolves
 */
function mainlineBase({ head, name, upstream, mergeBase, commitOf }) {
  const commit = commitOf(head)
  for (const ref of [...(upstream ? [upstream] : []), ...MAINLINE]) {
    const base = mergeBase(head, ref)
    if (base !== null && base !== commit) return { base, against: `where ${name} meets ${ref}` }
  }
  return null
}

/**
 * The base a working tree or a new branch at `head` is held to: its mainlineBase, or else the
 * release before it. A null base is one not found.
 * @param {BranchInput} input
 * @returns {{ base: string | null, against: string }} `against` names the ref or release taken
 */
function branchBase(input) {
  const mainline = mainlineBase(input)
  if (mainline) return mainline
  const release = input.releaseBefore(input.head)
  return {
    base: release === null ? null : input.commitOf(release),
    against: `the release before ${input.name}${release ? ` (${release})` : ''}`,
  }
}

/**
 * The bases the working tree is held to: the last commit, which holds what is not committed yet,
 * and the branchBase of HEAD. A base CI names stands in for the release before HEAD.
 * @param {ReleaseBaseReaders & { upstream: string | null, named: boolean }} input `named` says
 *   whether CI names a base
 * @returns {Array<{ base: string | null, against: string }>} the last commit first
 */
function workingTreeBases({ upstream, named, mergeBase, commitOf, releaseBefore }) {
  const head = { head: 'HEAD', name: 'HEAD', upstream, mergeBase, commitOf, releaseBefore }
  const lastCommit = { base: commitOf('HEAD'), against: 'the last commit' }
  const branch = named ? mainlineBase(head) : branchBase(head)
  return branch ? [lastCommit, branch] : [lastCommit]
}

/**
 * The bases a commit CI names holds the working tree to. A commit the clone has gives where HEAD
 * meets it. The all-zero id a tag or a new branch gives, and a commit the clone does not have,
 * which a rewrite of CI's last passing commit leaves, give the releaseBases of HEAD.
 * @param {NamedBaseInput} input
 * @returns {{ bases: Array<{ base: string | null, against: string }>, note: string | null }}
 *   `note` says when a commit the clone does not have was read as the all-zero id
 */
function namedBases({ named, variable, hasCommit, mergeBase, commitOf, releaseBefore }) {
  if (!isMissingCommit(named) && hasCommit(named)) {
    return {
      bases: [{ base: mergeBase('HEAD', named), against: `where HEAD meets ${variable}` }],
      note: null,
    }
  }
  const note = isMissingCommit(named)
    ? null
    : `${variable} names ${named.slice(0, 8)}, which this clone does not have, so HEAD is held to the release before it, as for a tag or a new branch`
  return {
    bases: releaseBases({ head: 'HEAD', name: 'HEAD', mergeBase, commitOf, releaseBefore }),
    note,
  }
}

/**
 * Jest options that change what coverage measures or how much of it has to pass, by the name the
 * command line takes with its dashes dropped and lower-cased. `--config` and `--rootDir` point Jest
 * at settings this guard does not read.
 */
const COVERAGE_OPTIONS = new Set([
  'coveragethreshold',
  'collectcoveragefrom',
  'coveragepathignorepatterns',
  'coverageprovider',
  'config',
  'rootdir',
])
/** Options that switch coverage off, with or without a `false` value. */
const COVERAGE_OFF = new Set(['nocoverage', 'nocollectcoverage'])
const COVERAGE_ON = new Set(['coverage', 'collectcoverage'])

/** A command that runs Jest, directly or through an npm script. */
const RUNS_JEST = /(?:^|[\s/])jest(?:\s|$)|\bnpm\s+(?:run\s+)?test(?::[\w-]+)?(?:\s|$)/

/**
 * @param {string} command one shell command
 * @returns {string[]} each option in it that changes what coverage measures or requires
 */
function overridesIn(command) {
  /** @type {string[]} */
  const found = []
  for (const token of command.split(/\s+/)) {
    const option = /^(-{1,2})([\w-]+)(?:=(.*))?$/.exec(token.replace(/^['"]|['"]$/g, ''))
    if (!option) continue
    const [, dashes, rawName, value] = option
    const name = rawName.replace(/-/g, '').toLowerCase()
    if (dashes === '-' ? name === 'c' : COVERAGE_OPTIONS.has(name) || COVERAGE_OFF.has(name)) {
      found.push(`${dashes}${rawName}`)
    } else if (dashes === '--' && COVERAGE_ON.has(name) && value === 'false') {
      found.push(token)
    }
  }
  return found
}

/**
 * @param {string} text shell text, one or more commands
 * @returns {string[]} each command in it, a line a backslash continues joined to the next and shell
 *   comments left out
 */
function commandsIn(text) {
  return text
    .replace(/\s*\\\r?\n\s*/g, ' ')
    .split('\n')
    .map((line) => line.replace(/(?:^|\s)#.*$/, ''))
    .join('\n')
    .split(/&&|\|\||[;|\n]/)
}

/**
 * @param {unknown} node part of a parsed workflow
 * @returns {string[]} every `run` step under it
 */
function runStepsIn(node) {
  if (Array.isArray(node)) return node.flatMap(runStepsIn)
  if (node === null || typeof node !== 'object') return []
  return Object.entries(node).flatMap(([key, value]) =>
    key === 'run' && typeof value === 'string' ? [value] : runStepsIn(value),
  )
}

/**
 * The shell a script, hook or workflow runs. A workflow's run steps are read as YAML reads them,
 * so a folded block is one command, and a workflow that does not parse is read as written.
 * @param {string} path where the text lives, such as `package.json test` or `.husky/pre-push`
 * @param {string} text the script, hook or workflow
 * @returns {string}
 */
function shellTextOf(path, text) {
  if (!/^\.github\/workflows\//.test(path)) return text
  try {
    return runStepsIn(yaml.load(text)).join('\n')
  } catch {
    return text
  }
}

/**
 * The coverage options a script, hook or workflow passes to Jest on its command line, where Jest
 * lays them over jest.config.js.
 * @param {string} text shell text, one or more commands
 * @returns {string[]} one line per offending option, with the command that carries it
 */
function commandLineOverrides(text) {
  /** @type {string[]} */
  const lines = []
  for (const command of commandsIn(text)) {
    if (!RUNS_JEST.test(command)) continue
    for (const option of overridesIn(command)) {
      lines.push(`\`${command.trim()}\` passes ${option} to Jest`)
    }
  }
  return lines
}

/**
 * Command line options that run some of the tests or none: a path or name filter, a project
 * choice, a shard, only changed, failed or related tests, a filter module, test file patterns and
 * roots, or a mode that lists tests, prints the config or clears the cache in place of running.
 */
const NARROWING_OPTIONS = new Set([
  'testPathPatterns',
  'testPathIgnorePatterns',
  'testNamePattern',
  'selectProjects',
  'ignoreProjects',
  'shard',
  'onlyChanged',
  'onlyFailures',
  'lastCommit',
  'changedFilesWithAncestor',
  'changedSince',
  'findRelatedTests',
  'filter',
  'listTests',
  'collectTests',
  'watch',
  'testMatch',
  'testRegex',
  'roots',
  'projects',
  'modulePathIgnorePatterns',
  'clearCache',
  'showConfig',
  'help',
  'version',
])

/** @param {string} name @returns {string} an option name with its dashes dropped, lower-cased */
const flatName = (name) => name.replace(/-/g, '').toLowerCase()

/** Each option Jest takes by its flat name and its aliases, with the flags yargs adds itself. */
const OPTION_NAMES = new Map([
  ['help', 'help'],
  ['h', 'help'],
  ['version', 'version'],
])
for (const [name, spec] of Object.entries(JEST_OPTIONS)) {
  OPTION_NAMES.set(flatName(name), name)
  for (const alias of [spec.alias ?? []].flat()) OPTION_NAMES.set(flatName(alias), name)
}

/**
 * @param {string} name a Jest option
 * @returns {'flag' | 'list' | 'value'} whether it stands alone, takes every word after it or takes
 *   one
 */
function optionArity(name) {
  const type = JEST_OPTIONS[name]?.type
  if (!(name in JEST_OPTIONS) || type === 'boolean') return 'flag'
  return type === 'array' ? 'list' : 'value'
}

/**
 * @param {string} written a flag as written after its dashes
 * @returns {{ name: string | undefined, negated: boolean }} the Jest option it names, and whether
 *   a `no-` prefix switches it off
 */
function optionNamed(written) {
  const name = OPTION_NAMES.get(flatName(written))
  if (name !== undefined || !/^no-?/i.test(written)) return { name, negated: false }
  const negated = OPTION_NAMES.get(flatName(written.replace(/^no-?/i, '')))
  return { name: negated, negated: negated !== undefined }
}

/**
 * The words a command hands Jest: those after the jest binary, or after the npm script that runs
 * it, where npm's own `--` is dropped. A shell redirection ends them.
 * @param {string} command one shell command that runs Jest
 * @returns {string[]}
 */
function jestWordsIn(command) {
  const words = command
    .trim()
    .split(/\s+/)
    .map((word) => word.replace(/^['"]|['"]$/g, ''))
  const redirect = words.findIndex((word) => /^\d*[<>]/.test(word))
  const handed = redirect >= 0 ? words.slice(0, redirect) : words
  const binary = handed.findIndex((word) => /(?:^|\/)jest$/.test(word))
  if (binary >= 0) return handed.slice(binary + 1)
  const npm = handed.indexOf('npm')
  const script = handed.findIndex((word, index) => index > npm && /^test(?::[\w-]+)?$/.test(word))
  const rest = handed.slice(script + 1)
  return rest[0] === '--' ? rest.slice(1) : rest
}

/** @param {string} pattern @returns {string} */
const pathPattern = (pattern) => `the test path pattern '${pattern}'`

/** @param {string | undefined} word @returns {boolean} whether an option can take it as a value */
const isValue = (word) => word !== undefined && !word.startsWith('-')

/**
 * What a Jest command line does to the set of tests Jest runs, read as Jest's parser reads it: an
 * option that stands alone takes no value but `true` or `false`, a list option takes every word up
 * to the next option, and any other option takes the next word. A word no option takes is a test
 * path pattern, and short flags written together, as `-io`, are each their own flag.
 * @param {string[]} words
 * @returns {string[]} each narrowing option with its value, and each test path pattern
 */
function narrowingIn(words) {
  /** @type {string[]} */
  const found = []
  for (let i = 0; i < words.length; i++) {
    const word = words[i]
    if (word === '--') {
      found.push(...words.slice(i + 1).map(pathPattern))
      break
    }
    const option = /^(-{1,2})([^-=][^=]*)(?:=(.*))?$/.exec(word)
    if (!option) {
      found.push(pathPattern(word))
      continue
    }
    const [, dashes, written, given] = option
    const flags = dashes === '--' ? [written] : [...written]
    const last = flags.pop() ?? ''
    for (const flag of flags) {
      const { name } = optionNamed(flag)
      if (name !== undefined && NARROWING_OPTIONS.has(name)) found.push(`--${name}`)
    }

    const { name, negated } = optionNamed(last)
    const arity = name === undefined ? 'flag' : optionArity(name)
    const values = given === undefined ? [] : [given]
    if (given === undefined && arity === 'value' && isValue(words[i + 1])) values.push(words[++i])
    while (given === undefined && arity === 'list' && isValue(words[i + 1])) values.push(words[++i])
    if (given === undefined && arity === 'flag' && /^(?:true|false)$/.test(words[i + 1] ?? '')) {
      values.push(words[++i])
    }
    if (name === undefined || negated || !NARROWING_OPTIONS.has(name)) continue
    if (arity === 'flag' ? values[0] !== 'false' : values.length === 0) found.push(`--${name}`)
    if (arity !== 'flag') found.push(...values.map((value) => `--${name}=${value}`))
  }
  return found
}

/**
 * Jest command lines that narrow the tests Jest runs where the base's do not: an option that runs
 * some of the tests or none, or a test path pattern, that the same script, hook or workflow in the
 * base does not pass.
 * @param {Map<string, string>} current shell text by where it lives, such as `package.json test`
 *   or `.husky/pre-push`
 * @param {Map<string, string>} base the same, as the base has it
 * @returns {string[]} one line per narrowing the base does not have
 */
function narrowedCommandLines(current, base) {
  /** @param {string | undefined} text @returns {Set<string>} */
  const narrowing = (text) => {
    /** @type {Set<string>} */
    const found = new Set()
    for (const command of commandsIn(text ?? '')) {
      if (!RUNS_JEST.test(command)) continue
      for (const entry of narrowingIn(jestWordsIn(command))) found.add(entry)
    }
    return found
  }
  /** @type {string[]} */
  const lines = []
  for (const [where, text] of current) {
    const had = narrowing(base.get(where))
    for (const entry of narrowing(text)) {
      if (!had.has(entry)) lines.push(`${where} passes ${entry} to Jest`)
    }
  }
  return lines
}

/** npm's names for running a script, and for running the test script. */
const NPM_RUN = new Set(['run', 'run-script', 'rum', 'urn'])
const NPM_TEST = new Set(['test', 't', 'tst'])

/**
 * @param {string} command one shell command
 * @returns {{ script: string, args: string[] } | null} the npm script it runs and the words npm
 *   hands that script after `--`, or null when it runs none
 */
function npmScriptCall(command) {
  const words = command
    .trim()
    .split(/\s+/)
    .map((word) => word.replace(/^['"]|['"]$/g, ''))
  const npm = words.findIndex((word) => /(?:^|\/)npm$/.test(word))
  if (npm < 0) return null
  const rest = words.slice(npm + 1)
  const verb = rest.findIndex((word) => !word.startsWith('-'))
  if (verb < 0) return null
  let script = NPM_TEST.has(rest[verb]) ? verb : -1
  if (NPM_RUN.has(rest[verb])) script = rest.findIndex((w, i) => i > verb && !w.startsWith('-'))
  if (script < 0) return null
  const after = rest.slice(script + 1)
  const handed = after.indexOf('--')
  return {
    script: NPM_TEST.has(rest[script]) && script === verb ? 'test' : rest[script],
    args: handed < 0 ? [] : after.slice(handed + 1),
  }
}

/**
 * @param {string[]} words the words a command hands Jest
 * @returns {boolean} whether they leave coverage on, the last coverage flag deciding
 */
function coverageIn(words) {
  let on = false
  for (let i = 0; i < words.length; i++) {
    const option = /^--([^=]+)(?:=(.*))?$/.exec(words[i])
    if (!option) continue
    const { name, negated } = optionNamed(option[1])
    if (name !== 'coverage') continue
    let value = option[2]
    if (value === undefined && /^(?:true|false)$/.test(words[i + 1] ?? '')) value = words[++i]
    on = negated ? value === 'false' : value !== 'false'
  }
  return on
}

/**
 * @param {string} text shell text
 * @param {Map<string, string>} texts shell text by where it lives, which holds the npm scripts by
 *   `package.json <name>`
 * @param {Set<string>} [following] the npm scripts already being followed
 * @returns {boolean} whether it runs Jest with coverage, directly or through npm scripts
 */
function runsCoverage(text, texts, following = new Set()) {
  return commandsIn(text).some((command) => {
    const call = npmScriptCall(command)
    if (call !== null) {
      const body = texts.get(`package.json ${call.script}`)
      if (body === undefined || following.has(call.script)) return false
      return runsCoverage(
        [body, ...call.args].join(' '),
        texts,
        new Set([...following, call.script]),
      )
    }
    return /(?:^|[\s/])jest(?:\s|$)/.test(command) && coverageIn(jestWordsIn(command))
  })
}

/**
 * The scripts and workflows that run Jest with coverage in the base, since those runs are what
 * hold the thresholds. A git hook is free to run the tests without coverage, since CI's coverage
 * run holds them.
 * @param {Map<string, string>} current shell text by where it lives, such as `package.json test`
 *   or `.husky/pre-push`
 * @param {Map<string, string>} base the same, as the base has it
 * @returns {string[]} one line per place that runs Jest with coverage in the base and not now
 */
function droppedCoverageRuns(current, base) {
  /** @type {string[]} */
  const lines = []
  for (const [where, text] of base) {
    if (where.startsWith('.husky/') || !runsCoverage(text, base)) continue
    const now = current.get(where)
    if (now === undefined) {
      lines.push(`${where} is gone, and the base runs Jest with coverage there`)
    } else if (!runsCoverage(now, current)) {
      lines.push(`${where} does not run Jest with coverage, and the base does`)
    }
  }
  return lines
}

/**
 * @param {Record<string, string> | undefined} scripts package.json's scripts
 * @returns {string[]} a line when `test:coverage` does not switch coverage on, since that script is
 *   what CI runs to enforce the thresholds
 */
function testCoverageScriptProblems(scripts) {
  const script = scripts?.['test:coverage']
  if (typeof script !== 'string') return ['package.json has no test:coverage script']
  const on = script.split(/\s+/).some((token) => /^--(?:coverage|collect-?coverage)$/i.test(token))
  return on ? [] : [`test:coverage (\`${script}\`) does not run Jest with --coverage`]
}

/**
 * @param {string} text
 * @returns {string} the text with every regular expression character escaped
 */
function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * The glob forms collectCoverageFrom entries use: `**` across directories, `*` and `?` within one,
 * and `{a,b}` alternatives.
 * @param {string} glob
 * @returns {RegExp}
 */
function globToRegExp(glob) {
  let pattern = ''
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i]
    if (glob.startsWith('**/', i)) {
      pattern += '(?:.*/)?'
      i += 2
    } else if (glob.startsWith('**', i)) {
      pattern += '.*'
      i += 1
    } else if (char === '*') {
      pattern += '[^/]*'
    } else if (char === '?') {
      pattern += '[^/]'
    } else if (char === '{' && glob.indexOf('}', i) > i) {
      const end = glob.indexOf('}', i)
      pattern += `(?:${glob
        .slice(i + 1, end)
        .split(',')
        .map(escapeRegExp)
        .join('|')})`
      i = end
    } else {
      pattern += escapeRegExp(char)
    }
  }
  return new RegExp(`^${pattern}$`)
}

/**
 * @param {Record<string, unknown> | null | undefined} config an evaluated Jest config
 * @returns {(path: string) => boolean} whether coverage counts a file, by its path from the
 *   repository root with forward slashes
 */
function coverageCollects(config) {
  const { collectFrom, ignorePatterns } = coverageSettings(config)
  const entries = collectFrom ?? ['**']
  const include = entries.filter((entry) => !entry.startsWith('!')).map(globToRegExp)
  const exclude = entries
    .filter((entry) => entry.startsWith('!'))
    .map((e) => globToRegExp(e.slice(1)))
  const ignore = ignorePatterns.map((p) => new RegExp(p.replace(/<rootDir>\/?/g, '/')))
  return (path) =>
    include.some((glob) => glob.test(path)) &&
    !exclude.some((glob) => glob.test(path)) &&
    !ignore.some((regex) => regex.test(`/${path}`))
}

/**
 * The modules a source file loads at runtime: static imports and re-exports that are not
 * type-only, `import()` and `require()` of a string literal.
 * @param {string} text
 * @param {string} fileName decides how the file is parsed, so a .tsx file reads as JSX
 * @returns {string[]}
 */
function runtimeImportsOf(text, fileName) {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest)
  /** @type {string[]} */
  const specifiers = []
  /** @param {import('typescript').Node} node */
  const visit = (node) => {
    if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly) {
      if (ts.isStringLiteral(node.moduleSpecifier)) specifiers.push(node.moduleSpecifier.text)
    } else if (ts.isExportDeclaration(node) && !node.isTypeOnly && node.moduleSpecifier) {
      if (ts.isStringLiteral(node.moduleSpecifier)) specifiers.push(node.moduleSpecifier.text)
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require')) &&
      node.arguments.length > 0 &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      specifiers.push(node.arguments[0].text)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return specifiers
}

/**
 * The path aliases a Jest config maps, as [pattern, replacement from the repository root] pairs.
 * @param {Record<string, unknown> | null | undefined} config
 * @returns {Array<[RegExp, string]>}
 */
function aliasesOf(config) {
  /** @type {Map<string, string>} */
  const mapped = new Map()
  for (const scope of scopesOf(config ?? {})) {
    const mapper = scope.moduleNameMapper
    if (mapper === null || typeof mapper !== 'object') continue
    for (const [pattern, replacement] of Object.entries(mapper)) {
      if (typeof replacement === 'string') {
        mapped.set(pattern, replacement.replace(/^<rootDir>\/?/, ''))
      }
    }
  }
  return [...mapped].map(([pattern, replacement]) => [new RegExp(pattern), replacement])
}

/** What an import without an extension can name, in the order the bundler tries them. */
const RESOLVE_SUFFIXES = [
  '',
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '/index.ts',
  '/index.tsx',
]

/**
 * @param {string} from the importing file, from the repository root
 * @param {string} specifier
 * @param {Set<string>} files every source file, from the repository root
 * @param {Array<[RegExp, string]>} aliases
 * @returns {string | null} the source file the import names, or null for a package or a file
 *   outside the sources
 */
function resolveImport(from, specifier, files, aliases) {
  let target = null
  if (specifier.startsWith('.')) {
    target = posix.join(posix.dirname(from), specifier)
  } else {
    const alias = aliases.find(([pattern]) => pattern.test(specifier))
    if (alias) target = posix.normalize(specifier.replace(alias[0], alias[1]))
  }
  if (target === null) return null
  const found = RESOLVE_SUFFIXES.map((suffix) => target + suffix).find((path) => files.has(path))
  return found ?? null
}

/**
 * Source files coverage counts that load a file coverage leaves out, which is how code moved into
 * a tests directory or renamed to a test file keeps running while it leaves the count. A type
 * declaration file carries no runtime code and is not named.
 * @param {Map<string, string>} sources every source file's text by its path from the repository
 *   root, with forward slashes
 * @param {Record<string, unknown> | null | undefined} config the evaluated Jest config
 * @returns {string[]} one line per such import
 */
function importsOfUncounted(sources, config) {
  const collects = coverageCollects(config)
  const aliases = aliasesOf(config)
  const files = new Set(sources.keys())
  /** @type {string[]} */
  const lines = []
  for (const [path, text] of sources) {
    if (!collects(path)) continue
    for (const specifier of runtimeImportsOf(text, path)) {
      const target = resolveImport(path, specifier, files, aliases)
      if (target !== null && !target.endsWith('.d.ts') && !collects(target)) {
        lines.push(`${path} loads ${target}, which coverage leaves out`)
      }
    }
  }
  return lines
}

/**
 * The comments that tell a coverage provider to leave lines out: `c8`, `v8` and `istanbul` ignore
 * hints and `node:coverage` disable. The providers match them by line, strings included, so this
 * does too.
 */
const IGNORE_HINT = /\b(?:[cv]8|istanbul)\s+ignore\b|\bnode:coverage\s+(?:ignore|disable)\b/

/**
 * @param {Map<string, string>} sources every source file's text by its path from the repository
 *   root, with forward slashes
 * @param {Record<string, unknown> | null | undefined} config the evaluated Jest config
 * @returns {string[]} one line per coverage ignore hint in a file coverage counts
 */
function coverageIgnoreHints(sources, config) {
  const collects = coverageCollects(config)
  /** @type {string[]} */
  const lines = []
  for (const [path, text] of sources) {
    if (!collects(path)) continue
    text.split(/\r?\n/).forEach((line, index) => {
      if (IGNORE_HINT.test(line)) lines.push(`${path}:${index + 1} carries a coverage ignore hint`)
    })
  }
  return lines
}

module.exports = {
  coverageSettings,
  loosenedCoverage,
  isMissingCommit,
  readPushedFeed,
  isReleaseTag,
  releaseBases,
  branchBase,
  workingTreeBases,
  namedBases,
  commandLineOverrides,
  narrowedCommandLines,
  droppedCoverageRuns,
  shellTextOf,
  testCoverageScriptProblems,
  jestViewProblems,
  importsOfUncounted,
  coverageIgnoreHints,
}
