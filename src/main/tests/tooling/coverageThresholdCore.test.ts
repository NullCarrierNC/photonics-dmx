import { describe, expect, it } from '@jest/globals'

/* eslint-disable @typescript-eslint/no-require-imports */
const {
  loosenedCoverage,
  isMissingCommit,
  readPushedFeed,
  namedBases,
  workingTreeBases,
  commandLineOverrides,
  narrowedCommandLines,
  droppedCoverageRuns,
  shellTextOf,
  testCoverageScriptProblems,
  jestViewProblems,
  importsOfUncounted,
  coverageIgnoreHints,
} = require('../../../../tools/coverageThresholdCore.cjs')
/* eslint-enable @typescript-eslint/no-require-imports */

type Config = Record<string, unknown>

const thresholds = (statements: number, branches: number, functions: number, lines: number) => ({
  global: { statements, branches, functions, lines },
})

const config = (overrides: Config = {}): Config => ({
  projects: [
    { displayName: 'engine', setupFilesAfterEnv: ['<rootDir>/setup.ts'] },
    { displayName: 'renderer' },
  ],
  coveragePathIgnorePatterns: ['/node_modules/', '/dist/'],
  collectCoverageFrom: ['src/**/*.{ts,tsx}', '!src/**/tests/**', '!src/**/*.d.ts'],
  coverageThreshold: thresholds(77, 80, 73, 77),
  ...overrides,
})

const withProject = (index: number, project: Config): Config => {
  const base = config()
  const projects = [...(base.projects as Config[])]
  projects[index] = { ...projects[index], ...project }
  return { ...base, projects }
}

describe('loosenedCoverage', () => {
  it('passes a config that matches its base', () => {
    expect(loosenedCoverage(config(), config())).toEqual([])
  })

  it('has nothing to compare with when the base has no config', () => {
    expect(loosenedCoverage(config(), null)).toEqual([])
  })

  it.each<[string, Config, Config, string]>([
    [
      'a provider the base does not use',
      { coverageProvider: 'babel' },
      { coverageProvider: 'v8' },
      'coverageProvider babel differs from the base v8',
    ],
    [
      'a provider where the base sets none',
      { coverageProvider: 'v8' },
      {},
      'coverageProvider v8 differs from the base babel',
    ],
    [
      'no provider where the base sets one',
      {},
      { coverageProvider: 'v8' },
      'coverageProvider babel differs from the base v8',
    ],
  ])('names %s', (_label, current, base, line) => {
    expect(loosenedCoverage(config(current), config(base))).toEqual([line])
  })

  it('passes the provider the base sets, and the default named outright', () => {
    const v8 = { coverageProvider: 'v8' }
    expect(loosenedCoverage(config(v8), config(v8))).toEqual([])
    expect(loosenedCoverage(config({ coverageProvider: 'babel' }), config())).toEqual([])
  })

  it('names each threshold set below the base', () => {
    const current = config({ coverageThreshold: thresholds(77, 79, 73, 70) })

    expect(loosenedCoverage(current, config())).toEqual([
      'global branches threshold 79 is below the base 80',
      'global lines threshold 70 is below the base 77',
    ])
  })

  it('passes thresholds held or raised', () => {
    expect(
      loosenedCoverage(config({ coverageThreshold: thresholds(78, 80, 74, 77) }), config()),
    ).toEqual([])
  })

  it('names a threshold the config dropped, a per-path one included', () => {
    const base = config({
      coverageThreshold: { ...thresholds(77, 80, 73, 77), './src/main/': { lines: 90 } },
    })
    const current = config({ coverageThreshold: { global: { statements: 77, branches: 80 } } })

    expect(loosenedCoverage(current, base)).toEqual([
      'global functions threshold is gone, and the base sets 73',
      'global lines threshold is gone, and the base sets 77',
      './src/main/ lines threshold is gone, and the base sets 90',
    ])
  })

  it("names a new path threshold below the base's global floors", () => {
    const current = config({
      coverageThreshold: {
        ...thresholds(77, 80, 73, 77),
        './src/renderer/': { statements: 0, branches: 0, functions: 0, lines: 0 },
      },
    })

    expect(loosenedCoverage(current, config())).toEqual([
      "./src/renderer/ statements threshold 0 is below the base's global 77",
      "./src/renderer/ branches threshold 0 is below the base's global 80",
      "./src/renderer/ functions threshold 0 is below the base's global 73",
      "./src/renderer/ lines threshold 0 is below the base's global 77",
    ])
  })

  it('names a global metric a new glob threshold leaves unset', () => {
    const current = config({
      coverageThreshold: { ...thresholds(77, 80, 73, 77), 'src/main/**/*.ts': { lines: 90 } },
    })

    expect(loosenedCoverage(current, config())).toEqual([
      "src/main/**/*.ts sets no statements threshold, and the base's global sets 77",
      "src/main/**/*.ts sets no branches threshold, and the base's global sets 80",
      "src/main/**/*.ts sets no functions threshold, and the base's global sets 73",
    ])
  })

  it('passes a new path threshold at or above the global floors, and one the base has', () => {
    const strict = { statements: 90, branches: 80, functions: 73, lines: 95 }
    const base = config({ coverageThreshold: { ...thresholds(77, 80, 73, 77), './a/': strict } })
    const current = config({
      coverageThreshold: { ...thresholds(77, 80, 73, 77), './a/': strict, './b/': strict },
    })

    expect(loosenedCoverage(current, base)).toEqual([])
    expect(
      loosenedCoverage(
        config({ coverageThreshold: { './b/': { lines: 0 } } }),
        config({ coverageThreshold: {} }),
      ),
    ).toEqual([])
  })

  it('names every threshold when the config sets none', () => {
    const current = config()
    delete current.coverageThreshold

    expect(loosenedCoverage(current, config())).toEqual([
      expect.stringContaining('global statements'),
      expect.stringContaining('global branches'),
      expect.stringContaining('global functions'),
      expect.stringContaining('global lines'),
    ])
  })

  it('names an exclusion added to collectCoverageFrom', () => {
    const current = config({
      collectCoverageFrom: [
        'src/**/*.{ts,tsx}',
        '!src/**/tests/**',
        '!src/**/*.d.ts',
        '!src/main/**',
      ],
    })

    expect(loosenedCoverage(current, config())).toEqual([
      "collectCoverageFrom adds the exclusion '!src/main/**'",
    ])
  })

  it('names a collectCoverageFrom entry narrowed or dropped', () => {
    const current = config({ collectCoverageFrom: ['src/**/*.ts', '!src/**/tests/**'] })

    expect(loosenedCoverage(current, config())).toEqual([
      "collectCoverageFrom drops 'src/**/*.{ts,tsx}'",
      "collectCoverageFrom drops '!src/**/*.d.ts'",
    ])
  })

  it('names every collectCoverageFrom entry when the config drops the list', () => {
    const current = config()
    delete current.collectCoverageFrom

    expect(loosenedCoverage(current, config())).toHaveLength(3)
  })

  it('passes an entry added to widen collectCoverageFrom', () => {
    const current = config({
      collectCoverageFrom: [
        'src/**/*.{ts,tsx}',
        'tools/**/*.cjs',
        '!src/**/tests/**',
        '!src/**/*.d.ts',
      ],
    })

    expect(loosenedCoverage(current, config())).toEqual([])
  })

  it('reads collectCoverageFrom and ignore patterns a project sets', () => {
    const current = withProject(0, {
      collectCoverageFrom: ['!src/photonics-dmx/**'],
      coveragePathIgnorePatterns: ['/src/main/'],
    })

    expect(loosenedCoverage(current, config())).toEqual([
      "collectCoverageFrom adds the exclusion '!src/photonics-dmx/**'",
      "coveragePathIgnorePatterns adds '/src/main/'",
    ])
  })

  it('names an ignore pattern added', () => {
    const current = config({ coveragePathIgnorePatterns: ['/node_modules/', '/dist/', '/src/'] })

    expect(loosenedCoverage(current, config())).toEqual(["coveragePathIgnorePatterns adds '/src/'"])
  })

  it("passes an ignore pattern removed, and Jest's default named outright", () => {
    const base = config()
    delete base.coveragePathIgnorePatterns

    expect(
      loosenedCoverage(config({ coveragePathIgnorePatterns: ['/node_modules/'] }), base),
    ).toEqual([])
  })
})

describe('loosenedCoverage on the tests Jest runs', () => {
  it('names a test path ignore pattern a project adds', () => {
    const current = withProject(0, { testPathIgnorePatterns: ['/node_modules/', '/src/main/'] })

    expect(loosenedCoverage(current, config())).toEqual([
      "engine: testPathIgnorePatterns adds '/src/main/'",
    ])
  })

  it('names a testRegex or testMatch entry dropped', () => {
    const base = withProject(0, { testRegex: ['\\.test\\.ts$', '\\.spec\\.ts$'] })
    const current = withProject(0, { testRegex: ['\\.test\\.ts$'] })
    const matchBase = withProject(1, { testMatch: ['**/*.test.tsx', '**/*.spec.tsx'] })
    const matchCurrent = withProject(1, { testMatch: ['**/*.test.tsx'] })

    expect(loosenedCoverage(current, base)).toEqual(["engine: testRegex drops '\\.spec\\.ts$'"])
    expect(loosenedCoverage(matchCurrent, matchBase)).toEqual([
      "renderer: testMatch drops '**/*.spec.tsx'",
    ])
  })

  it("names Jest's default testMatch dropped when a narrower testRegex replaces it", () => {
    const current = withProject(1, { testRegex: 'renderer/.*\\.test\\.tsx$' })

    expect(loosenedCoverage(current, config())).toEqual([
      "renderer: testMatch drops '**/__tests__/**/*.?([mc])[jt]s?(x)'",
      "renderer: testMatch drops '**/?(*.)+(spec|test).?([mc])[jt]s?(x)'",
    ])
  })

  it('names a root narrowed and passes one widened', () => {
    const base = withProject(0, { roots: ['<rootDir>/src'] })

    expect(loosenedCoverage(withProject(0, { roots: ['<rootDir>/src/main'] }), base)).toEqual([
      "engine: roots drops '<rootDir>/src'",
    ])
    expect(loosenedCoverage(withProject(0, { roots: ['<rootDir>'] }), base)).toEqual([])
  })

  it('names a project dropped', () => {
    const base = config()
    const current = config({ projects: [(base.projects as Config[])[0]] })

    expect(loosenedCoverage(current, base)).toEqual(["projects drops 'renderer'"])
  })

  it('names a module path ignore pattern a project adds', () => {
    const current = withProject(1, { modulePathIgnorePatterns: ['<rootDir>/src/renderer/src/'] })

    expect(loosenedCoverage(current, config())).toEqual([
      "renderer: modulePathIgnorePatterns adds '<rootDir>/src/renderer/src/'",
    ])
  })

  it('names a test name pattern the config sets or changes', () => {
    expect(loosenedCoverage(config({ testNamePattern: 'fast' }), config())).toEqual([
      "testNamePattern is set to 'fast'",
    ])
    expect(
      loosenedCoverage(config({ testNamePattern: 'fast' }), config({ testNamePattern: '.' })),
    ).toEqual(["testNamePattern is set to 'fast'"])
  })

  it('names a config that runs only changed, failed or related tests, or lists them', () => {
    const current = config({
      onlyChanged: true,
      onlyFailures: true,
      lastCommit: true,
      changedFilesWithAncestor: true,
      changedSince: 'development',
      findRelatedTests: true,
      filter: '<rootDir>/filter.js',
      listTests: true,
      collectTests: true,
      watch: true,
    })

    expect(loosenedCoverage(current, config())).toEqual([
      'onlyChanged is set to true',
      'onlyFailures is set to true',
      'lastCommit is set to true',
      'changedFilesWithAncestor is set to true',
      "changedSince is set to 'development'",
      'findRelatedTests is set to true',
      "filter is set to '<rootDir>/filter.js'",
      'listTests is set to true',
      'collectTests is set to true',
      'watch is set to true',
    ])
  })

  it('passes a test name pattern or module path ignore pattern the base already has', () => {
    const base = withProject(0, { modulePathIgnorePatterns: ['<rootDir>/out/'] })
    const both = { ...base, testNamePattern: 'fast', onlyChanged: false }

    expect(loosenedCoverage(both, { ...base, testNamePattern: 'fast' })).toEqual([])
    expect(loosenedCoverage(config(), both)).toEqual([])
  })

  it('passes a test path ignore pattern removed and a project added', () => {
    const base = withProject(0, { testPathIgnorePatterns: ['/node_modules/', '/src/renderer/'] })
    const current = config({
      projects: [...(config().projects as Config[]), { displayName: 'tools' }],
    })

    expect(loosenedCoverage(current, base)).toEqual([])
  })
})

describe('loosenedCoverage across a move to projects', () => {
  const testRegex = '(/__tests__/.*|(\\.|/)(test|spec))\\.tsx?$'
  const topLevel: Config = { testRegex, roots: ['<rootDir>/src'] }
  const engine = (overrides: Config = {}): Config => ({
    displayName: 'engine',
    testRegex,
    roots: ['<rootDir>/src'],
    testPathIgnorePatterns: ['/node_modules/', '<rootDir>/src/renderer/'],
    ...overrides,
  })
  const renderer = (overrides: Config = {}): Config => ({
    displayName: 'renderer',
    testRegex,
    roots: ['<rootDir>/src/renderer'],
    ...overrides,
  })

  it('passes projects that split the folders between them', () => {
    expect(loosenedCoverage({ projects: [engine(), renderer()] }, topLevel)).toEqual([])
  })

  it('names a testRegex entry no project keeps', () => {
    const current = { projects: [engine({ testRegex: '\\.test\\.ts$' }), renderer()] }

    expect(loosenedCoverage(current, topLevel)).toEqual([`engine: testRegex drops '${testRegex}'`])
  })

  it('names an ignore pattern no other project runs the tests under', () => {
    const current = {
      projects: [
        engine({ testPathIgnorePatterns: ['/node_modules/', '<rootDir>/src/main/'] }),
        renderer(),
      ],
    }

    expect(loosenedCoverage(current, topLevel)).toEqual([
      "engine: testPathIgnorePatterns adds '<rootDir>/src/main/'",
    ])
  })

  it('names an ignore pattern that matches more than the other project folder', () => {
    const current = {
      projects: [
        engine({ testPathIgnorePatterns: ['/node_modules/', '<rootDir>/src/render.*/'] }),
        renderer(),
      ],
    }

    expect(loosenedCoverage(current, topLevel)).toEqual([
      "engine: testPathIgnorePatterns adds '<rootDir>/src/render.*/'",
    ])
  })

  it('names a module path ignore pattern a project adds', () => {
    const current = {
      projects: [engine(), renderer({ modulePathIgnorePatterns: ['<rootDir>/src/renderer/src/'] })],
    }

    expect(loosenedCoverage(current, topLevel)).toEqual([
      "engine: testPathIgnorePatterns adds '<rootDir>/src/renderer/'",
      "renderer: modulePathIgnorePatterns adds '<rootDir>/src/renderer/src/'",
    ])
  })

  it('names a root no project holds', () => {
    const current = { projects: [engine({ roots: ['<rootDir>/src/main'] }), renderer()] }

    expect(loosenedCoverage(current, topLevel)).toEqual(["roots drops '<rootDir>/src'"])
  })

  it('passes projects folded back into the top level', () => {
    expect(loosenedCoverage(topLevel, { projects: [engine(), renderer()] })).toEqual([])
  })
})

describe('isMissingCommit', () => {
  it('reads the all-zero id and an empty one as no commit', () => {
    expect(isMissingCommit('0000000000000000000000000000000000000000')).toBe(true)
    expect(isMissingCommit('')).toBe(true)
    expect(isMissingCommit(undefined)).toBe(true)
    expect(isMissingCommit('a19a212d4f815a46458285dcdbcfcca57608964a')).toBe(false)
  })
})

describe('namedBases', () => {
  const ZERO = '0'.repeat(40)
  const HEAD = 'a'.repeat(40)
  const MAINLINE = 'b'.repeat(40)
  const RELEASE = 'c'.repeat(40)
  const NAMED = 'd'.repeat(40)
  const mainline = { base: MAINLINE, against: 'where HEAD meets development' }
  const release = { base: RELEASE, against: 'the release before HEAD (v1.0.0)' }
  const input = (overrides: Record<string, unknown> = {}) => ({
    named: ZERO,
    variable: 'BASE_REF',
    hasCommit: (sha: string) => sha === NAMED,
    mergeBase: (_commit: string, other: string) =>
      ({ development: MAINLINE, [NAMED]: NAMED })[other] ?? null,
    commitOf: (ref: string) => ({ HEAD, 'v1.0.0': RELEASE })[ref] ?? null,
    releaseBefore: () => 'v1.0.0',
    ...overrides,
  })

  it('holds HEAD to where it meets a named commit the clone has', () => {
    expect(namedBases(input({ named: NAMED }))).toEqual({
      bases: [{ base: NAMED, against: 'where HEAD meets BASE_REF' }],
      note: null,
    })
  })

  it('holds HEAD off development to where it meets development and the release before it', () => {
    expect(namedBases(input())).toEqual({ bases: [mainline, release], note: null })
  })

  it('holds HEAD on development to the release before it', () => {
    const onDevelopment = input({ mergeBase: () => HEAD })

    expect(namedBases(onDevelopment)).toEqual({ bases: [release], note: null })
  })

  it('finds no base for HEAD on development with no release before it', () => {
    const bare = input({ mergeBase: () => HEAD, releaseBefore: () => null })

    expect(namedBases(bare).bases).toEqual([{ base: null, against: 'the release before HEAD' }])
  })

  it('reads a named commit the clone does not have as the all-zero id, with a note', () => {
    const { bases, note } = namedBases(input({ named: 'e'.repeat(40) }))

    expect(bases).toEqual([mainline, release])
    expect(note).toContain('BASE_REF names eeeeeeee, which this clone does not have')
  })
})

describe('workingTreeBases', () => {
  const HEAD = 'a'.repeat(40)
  const UPSTREAM = 'b'.repeat(40)
  const MAINLINE = 'c'.repeat(40)
  const RELEASE = 'd'.repeat(40)
  const lastCommit = { base: HEAD, against: 'the last commit' }
  const input = (bases: Record<string, string>, overrides: Record<string, unknown> = {}) => ({
    upstream: 'origin/feature',
    named: false,
    mergeBase: (_commit: string, other: string) => bases[other] ?? null,
    commitOf: (ref: string) => ({ HEAD, 'v1.0.0': RELEASE })[ref] ?? null,
    releaseBefore: () => 'v1.0.0',
    ...overrides,
  })

  it('holds HEAD to where it meets its upstream first', () => {
    expect(
      workingTreeBases(input({ 'origin/feature': UPSTREAM, 'development': MAINLINE })),
    ).toEqual([lastCommit, { base: UPSTREAM, against: 'where HEAD meets origin/feature' }])
  })

  it('passes over a ref that meets HEAD at HEAD itself', () => {
    expect(
      workingTreeBases(
        input({ 'origin/feature': HEAD, 'development': HEAD, 'origin/development': MAINLINE }),
      ),
    ).toEqual([lastCommit, { base: MAINLINE, against: 'where HEAD meets origin/development' }])
  })

  it('holds HEAD to the release before it when every ref meets it at HEAD', () => {
    expect(workingTreeBases(input({ 'origin/feature': HEAD, 'development': HEAD }))).toEqual([
      lastCommit,
      { base: RELEASE, against: 'the release before HEAD (v1.0.0)' },
    ])
  })

  it('names a release it cannot find as a base not found', () => {
    expect(workingTreeBases(input({}, { releaseBefore: () => null }))).toEqual([
      lastCommit,
      { base: null, against: 'the release before HEAD' },
    ])
  })

  it('leaves the release before HEAD to a base CI names', () => {
    expect(workingTreeBases(input({ development: HEAD }, { named: true }))).toEqual([lastCommit])
  })
})

describe('readPushedFeed', () => {
  const zero = '0'.repeat(40)
  const local = 'a'.repeat(40)
  const remote = 'b'.repeat(40)

  it('reads each line git gives the pre-push hook', () => {
    const text = [
      `refs/heads/feature ${local} refs/heads/feature ${remote}`,
      `refs/heads/new ${local} refs/heads/new ${zero}`,
      '',
    ].join('\n')

    expect(readPushedFeed(text).refs).toEqual([
      {
        localRef: 'refs/heads/feature',
        localSha: local,
        remoteRef: 'refs/heads/feature',
        remoteSha: remote,
      },
      { localRef: 'refs/heads/new', localSha: local, remoteRef: 'refs/heads/new', remoteSha: zero },
    ])
  })

  it('leaves out a push that deletes a remote ref', () => {
    expect(readPushedFeed(`(delete) ${zero} refs/heads/gone ${remote}\n`)).toEqual({
      refs: [],
      problem: null,
    })
  })

  it.each(['', 'not a push\n', `refs/heads/feature ${local}\n`])(
    'names a problem with a feed of no ref line: %j',
    (text) => {
      expect(readPushedFeed(text)).toEqual({
        refs: [],
        problem: expect.stringContaining('the push on stdin holds no'),
      })
    },
  )
})

describe('commandLineOverrides', () => {
  it('names a threshold passed to Jest on the command line', () => {
    expect(commandLineOverrides(`jest --coverage --coverageThreshold='{}'`)).toEqual([
      "`jest --coverage --coverageThreshold='{}'` passes --coverageThreshold to Jest",
    ])
  })

  it('reads each command in a hook chain that runs Jest through npm', () => {
    const hook =
      'npm run lint:check && npm run test:coverage -- --randomize --collect-coverage-from=src/a.ts'

    expect(commandLineOverrides(hook)).toEqual([
      '`npm run test:coverage -- --randomize --collect-coverage-from=src/a.ts` passes --collect-coverage-from to Jest',
    ])
  })

  it('names another config, another root and coverage switched off', () => {
    expect(commandLineOverrides('npx jest -c other.config.js --rootDir src/main')).toHaveLength(2)
    expect(commandLineOverrides('jest --coverage=false')).toHaveLength(1)
    expect(commandLineOverrides('npm test -- --no-coverage')).toHaveLength(1)
  })

  it('passes options that only choose which tests run', () => {
    expect(
      commandLineOverrides('npm run test:coverage -- --randomize --selectProjects engine'),
    ).toEqual([])
  })

  it('reads a command a backslash continues onto the next line as one', () => {
    const hook = 'npm run lint:check && npm run test:coverage -- \\\n  --coverageThreshold={}'

    expect(commandLineOverrides(hook)).toEqual([
      '`npm run test:coverage -- --coverageThreshold={}` passes --coverageThreshold to Jest',
    ])
  })

  it('leaves out commands that do not run Jest', () => {
    expect(
      commandLineOverrides("bash -c 'echo --config'\nnode tools/check.mjs --config x"),
    ).toEqual([])
  })
})

describe('narrowedCommandLines', () => {
  const texts = (entries: Record<string, string>): Map<string, string> =>
    new Map(Object.entries(entries))
  const base = texts({
    'package.json test': 'jest',
    'package.json test:watch': 'jest --watch',
    'package.json test:coverage': 'jest --coverage',
    '.husky/pre-push': 'npm run lint:check && npm run test:coverage -- --randomize',
  })
  const withScript = (command: string): Map<string, string> =>
    new Map([...base, ['package.json test:coverage', command]])

  it('passes command lines that match the base', () => {
    expect(narrowedCommandLines(base, base)).toEqual([])
  })

  it('names each option that narrows the tests a script runs', () => {
    const current = withScript(
      'jest --coverage --testPathIgnorePatterns src/renderer --selectProjects engine --shard=1/4',
    )

    expect(narrowedCommandLines(current, base)).toEqual([
      'package.json test:coverage passes --testPathIgnorePatterns=src/renderer to Jest',
      'package.json test:coverage passes --selectProjects=engine to Jest',
      'package.json test:coverage passes --shard=1/4 to Jest',
    ])
  })

  it('names a test name pattern by its short flag', () => {
    expect(narrowedCommandLines(withScript('jest --coverage -t fast'), base)).toEqual([
      'package.json test:coverage passes --testNamePattern=fast to Jest',
    ])
  })

  it('names a test path pattern and leaves out the values options take', () => {
    const current = withScript('jest --coverage src/photonics-dmx --maxWorkers 2 --seed=4')

    expect(narrowedCommandLines(current, base)).toEqual([
      "package.json test:coverage passes the test path pattern 'src/photonics-dmx' to Jest",
    ])
  })

  it('names runs of changed, failed or related tests, and runs that list tests', () => {
    const current = withScript('jest --coverage -o --onlyFailures --findRelatedTests --listTests')

    expect(narrowedCommandLines(current, base)).toEqual([
      'package.json test:coverage passes --onlyChanged to Jest',
      'package.json test:coverage passes --onlyFailures to Jest',
      'package.json test:coverage passes --findRelatedTests to Jest',
      'package.json test:coverage passes --listTests to Jest',
    ])
  })

  it('names an ignore pattern widened against the one the base passes', () => {
    const was = withScript('jest --coverage --testPathIgnorePatterns=/dist/')
    const is = withScript('jest --coverage --testPathIgnorePatterns /dist/ /src/main/')

    expect(narrowedCommandLines(is, was)).toEqual([
      'package.json test:coverage passes --testPathIgnorePatterns=/src/main/ to Jest',
    ])
  })

  it('names what a hook passes through npm after its --', () => {
    const current = new Map([
      ...base,
      ['.husky/pre-push', 'npm run lint:check && npm run test:coverage -- --randomize src/main'],
    ])

    expect(narrowedCommandLines(current, base)).toEqual([
      ".husky/pre-push passes the test path pattern 'src/main' to Jest",
    ])
  })

  it('names a new script that narrows the run', () => {
    const current = new Map([...base, ['package.json test:engine', 'jest --selectProjects engine']])

    expect(narrowedCommandLines(current, base)).toEqual([
      'package.json test:engine passes --selectProjects=engine to Jest',
    ])
  })

  it('passes a narrowing the base already has and one switched off', () => {
    const current = withScript('jest --coverage --randomize --no-watch --onlyChanged=false')

    expect(narrowedCommandLines(new Map([...base, ...current]), base)).toEqual([])
    expect(
      narrowedCommandLines(texts({ 'package.json test:watch': 'jest --watch' }), base),
    ).toEqual([])
  })

  it('leaves out a redirection and commands that do not run Jest', () => {
    const current = new Map([
      ...base,
      ['package.json test:coverage', 'jest --coverage > coverage.txt 2>&1'],
      ['package.json cue-sim', 'node tools/cue-sim.mjs src/cues'],
    ])

    expect(narrowedCommandLines(current, base)).toEqual([])
  })
})

describe('shellTextOf', () => {
  const workflow = '.github/workflows/verify.yml'
  const steps = (...runs: string[]): string =>
    ['jobs:', '  test:', '    steps:', ...runs.map((run) => `      - ${run}`)].join('\n')
  const base = (): Map<string, string> =>
    new Map([[workflow, shellTextOf(workflow, steps('run: npm run test:coverage'))]])

  it('reads a folded workflow step as one command', () => {
    const folded = steps('run: >-\n          npm run test:coverage --\n          --shard=1/2')

    expect(
      narrowedCommandLines(new Map([[workflow, shellTextOf(workflow, folded)]]), base()),
    ).toEqual([`${workflow} passes --shard=1/2 to Jest`])
  })

  it('reads a step a backslash continues as one command', () => {
    const continued = steps(
      'run: |\n          npm ci\n          npm run test:coverage -- \\\n            --coverageThreshold={}',
    )

    expect(commandLineOverrides(shellTextOf(workflow, continued))).toHaveLength(1)
  })

  it("reads only a workflow's run steps", () => {
    const text = steps("name: 'npm test -- --shard=1/2'", 'run: npm run test:coverage')

    expect(shellTextOf(workflow, text)).toBe('npm run test:coverage')
  })

  it('reads a hook or a script as written', () => {
    expect(shellTextOf('.husky/pre-push', 'npm run lint:check\n')).toBe('npm run lint:check\n')
    expect(shellTextOf('package.json test', 'jest')).toBe('jest')
  })
})

describe('droppedCoverageRuns', () => {
  const base = new Map([
    ['package.json test', 'jest'],
    ['package.json test:coverage', 'jest --coverage'],
    ['.husky/pre-push', 'npm run lint:check && npm run test:coverage -- --randomize'],
    ['.github/workflows/verify.yml', 'npm ci\nnpm run test:coverage -- --randomize'],
  ])
  const withEntry = (where: string, text: string): Map<string, string> =>
    new Map([...base, [where, text]])

  it('passes scripts and workflows that run Jest with coverage as the base does', () => {
    expect(droppedCoverageRuns(base, base)).toEqual([])
  })

  it('lets a git hook run the tests without coverage, or be removed', () => {
    const current = withEntry('.husky/pre-push', 'npm run lint:check && npm test -- --randomize')
    const without = new Map([...base].filter(([where]) => where !== '.husky/pre-push'))

    expect(droppedCoverageRuns(current, base)).toEqual([])
    expect(droppedCoverageRuns(without, base)).toEqual([])
  })

  it('names a workflow that stops running coverage and one that is gone', () => {
    const current = withEntry('.github/workflows/verify.yml', 'npm ci\nnpm test')
    const without = new Map([...base].filter(([where]) => where !== '.github/workflows/verify.yml'))

    expect(droppedCoverageRuns(current, base)).toEqual([
      '.github/workflows/verify.yml does not run Jest with coverage, and the base does',
    ])
    expect(droppedCoverageRuns(without, base)).toEqual([
      '.github/workflows/verify.yml is gone, and the base runs Jest with coverage there',
    ])
  })

  it('names a workflow whose coverage run sits in a comment', () => {
    const current = withEntry('.github/workflows/verify.yml', 'npm ci\n# npm run test:coverage')

    expect(droppedCoverageRuns(current, base)).toHaveLength(1)
  })

  it('follows npm scripts to the Jest command they run', () => {
    const viaScript = new Map([
      ...base,
      ['package.json verify', 'npm run lint:check && npm run test:coverage'],
      ['.github/workflows/verify.yml', 'npm ci\nnpm run verify -- --randomize'],
    ])
    const direct = withEntry('.github/workflows/verify.yml', 'npx jest --coverage --randomize')
    const offScript = new Map([...viaScript, ['package.json verify', 'npm run test']])

    expect(droppedCoverageRuns(viaScript, base)).toEqual([])
    expect(droppedCoverageRuns(direct, base)).toEqual([])
    expect(droppedCoverageRuns(offScript, base)).toEqual([
      '.github/workflows/verify.yml does not run Jest with coverage, and the base does',
    ])
  })

  it('names a test:coverage script that stops collecting coverage', () => {
    const current = withEntry('package.json test:coverage', 'jest --coverage=false')

    expect(droppedCoverageRuns(current, base)).toEqual([
      'package.json test:coverage does not run Jest with coverage, and the base does',
      '.github/workflows/verify.yml does not run Jest with coverage, and the base does',
    ])
  })
})

describe('testCoverageScriptProblems', () => {
  it('passes a test:coverage script that runs Jest with coverage', () => {
    expect(testCoverageScriptProblems({ 'test:coverage': 'jest --coverage' })).toEqual([])
  })

  it('names a test:coverage script that does not collect coverage', () => {
    expect(testCoverageScriptProblems({ 'test:coverage': 'jest' })).toEqual([
      'test:coverage (`jest`) does not run Jest with --coverage',
    ])
    expect(testCoverageScriptProblems({})).toEqual(['package.json has no test:coverage script'])
  })
})

describe('jestViewProblems', () => {
  const view = (lines: number, roots = ['/repo/src']) => ({
    globalConfig: {
      coverageThreshold: thresholds(77, 80, 73, lines),
      collectCoverageFrom: ['src/**/*.ts'],
      coverageProvider: 'v8',
      onlyChanged: false,
    },
    configs: [{ displayName: { name: 'engine', color: 'white' }, roots }],
  })

  it('passes a config Jest reads as the guard does', () => {
    expect(jestViewProblems(view(77), view(77))).toEqual([])
  })

  it('names a threshold Jest reads lower than the guard', () => {
    expect(jestViewProblems(view(77), view(0))).toEqual([
      'coverageThreshold is {"global":{"statements":77,"branches":80,"functions":73,"lines":0}} under Jest, and {"global":{"statements":77,"branches":80,"functions":73,"lines":77}} as the guard reads it',
    ])
  })

  it('names a project setting and a project count Jest reads differently', () => {
    expect(jestViewProblems(view(77), view(77, ['/repo/src/main']))).toEqual([
      'project 1 roots is ["/repo/src/main"] under Jest, and ["/repo/src"] as the guard reads it',
    ])
    expect(jestViewProblems(view(77), { ...view(77), configs: [...view(77).configs, {}] })).toEqual(
      ['the project count is 2 under Jest, and 1 as the guard reads it'],
    )
  })
})

describe('importsOfUncounted', () => {
  const settings = config({
    moduleNameMapper: { '^@renderer/(.*)$': '<rootDir>/src/renderer/src/$1' },
    collectCoverageFrom: [
      'src/**/*.{ts,tsx}',
      '!src/**/tests/**',
      '!src/**/*.test.{ts,tsx}',
      '!src/**/*.spec.{ts,tsx}',
      '!src/**/*.d.ts',
    ],
  })
  const sources = (files: Record<string, string>) => new Map(Object.entries(files))

  it('names a source file that loads code moved into a tests directory', () => {
    const files = sources({
      'src/main/sender.ts': "import { open } from './tests/port'\nexport const run = open",
      'src/main/tests/port.ts': 'export const open = () => 1',
    })

    expect(importsOfUncounted(files, settings)).toEqual([
      'src/main/sender.ts loads src/main/tests/port.ts, which coverage leaves out',
    ])
  })

  it('names code renamed to a spec file and code reached through an alias', () => {
    const files = sources({
      'src/main/a.ts': "export * from './port.spec'",
      'src/main/port.spec.ts': 'export const open = 1',
      'src/renderer/src/page.tsx': "const m = await import('@renderer/tests/util')",
      'src/renderer/src/tests/util.ts': 'export const u = 1',
    })

    expect(importsOfUncounted(files, settings)).toEqual([
      'src/main/a.ts loads src/main/port.spec.ts, which coverage leaves out',
      'src/renderer/src/page.tsx loads src/renderer/src/tests/util.ts, which coverage leaves out',
    ])
  })

  it('passes a test loading source, a type-only import and a declaration file', () => {
    const files = sources({
      'src/main/a.ts': "import type { T } from './tests/types'\nimport './env'\nexport const a = 1",
      'src/main/env.d.ts': 'declare const x: number',
      'src/main/tests/types.ts': 'export type T = number',
      'src/main/tests/a.test.ts': "import { a } from '../a'",
    })

    expect(importsOfUncounted(files, settings)).toEqual([])
  })
})

describe('coverageIgnoreHints', () => {
  it('names each ignore hint in a file coverage counts', () => {
    const files = new Map([
      ['src/main/a.ts', 'const a = 1\n/* v8 ignore next */\nif (a) run()'],
      ['src/main/b.ts', '/* c8 ignore start */\nrun()\n/* c8 ignore stop */'],
      ['src/main/c.ts', '/* istanbul ignore else */'],
    ])

    expect(coverageIgnoreHints(files, config())).toEqual([
      'src/main/a.ts:2 carries a coverage ignore hint',
      'src/main/b.ts:1 carries a coverage ignore hint',
      'src/main/b.ts:3 carries a coverage ignore hint',
      'src/main/c.ts:1 carries a coverage ignore hint',
    ])
  })

  it('passes a hint in a test file and a source file without one', () => {
    const files = new Map([
      ['src/main/tests/a.test.ts', '/* v8 ignore next */'],
      ['src/main/a.ts', '// the provider ignores nothing here'],
    ])

    expect(coverageIgnoreHints(files, config())).toEqual([])
  })
})
