import { afterEach, describe, expect, it } from '@jest/globals'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gitFreeEnv } from '../helpers/gitFreeEnv'

/* eslint-disable @typescript-eslint/no-require-imports */
const {
  CUE_SIM_ENTRY,
  importClosure,
  planChecks,
  parseNameStatus,
  projectsFor,
  pushGateSteps,
} = require('../../../../tools/verifyQuickCore.cjs')
/* eslint-enable @typescript-eslint/no-require-imports */

type Change = { status: string; path: string }
type Plan = {
  mode: 'quick' | 'full'
  reasons: string[]
  formatFiles: string[]
  lintFiles: string[]
  typecheckProjects: string[]
  testFiles: string[]
  signingTests: string[]
  dependencyChecks: boolean
  cueSim: boolean
  cueVersions: boolean
  knip: boolean
}

type Step = { name: string; command: string; args: string[]; note?: string }
type PushGate = { steps: Step[]; skipped: Array<{ name: string; reason: string }> }

const repository = join(__dirname, '../../../..')
const readRepository = (path: string): string | null => {
  const file = join(repository, path)
  return existsSync(file) && statSync(file).isFile() ? readFileSync(file, 'utf8') : null
}
const cueSimSources: Set<string> = importClosure(CUE_SIM_ENTRY, readRepository)

const plan = (changes: Change[]): Plan => planChecks(changes, cueSimSources)
const modified = (...paths: string[]): Change[] => paths.map((path) => ({ status: 'M', path }))

describe('planChecks', () => {
  it('keeps a source and test change to the quick set with the files it touched', () => {
    const result = plan(
      modified(
        'src/photonics-dmx/processors/AudioCueProcessor.ts',
        'src/photonics-dmx/tests/processors/AudioCueProcessor.idle.test.ts',
      ),
    )

    expect(result.mode).toBe('quick')
    expect(result.reasons).toEqual([])
    expect(result.lintFiles).toHaveLength(2)
    expect(result.testFiles).toHaveLength(2)
    expect(result.dependencyChecks).toBe(false)
  })

  it.each([
    ['package.json'],
    ['package-lock.json'],
    ['jest.config.js'],
    ['eslint.config.mjs'],
    ['electron.vite.config.ts'],
    ['tsconfig.web.json'],
    ['tools/size-budget.mjs'],
    ['metrics/explicit-any-budget.txt'],
    ['.husky/pre-push'],
    ['.github/workflows/verify.yml'],
    ['resources/defaults/node-data/cues/audio/audio-motion-default.json'],
    ['src/photonics-dmx/tests/jest.setup.ts'],
    ['src/renderer/src/tests/setup.ts'],
    ['src/main/__mocks__/electron.ts'],
    ['src/photonics-dmx/tests/goldens/yarg-stagekit/Frenzy.json'],
    ['src/photonics-dmx/tests/historical/v0.7.0-alpha.7-user/prefs.json'],
    ['src/main/tests/wireCheck/scenarios/strobes-disabled-strobe-off.json'],
  ])('takes the full set when %s changes', (path) => {
    const result = plan(modified(path))

    expect(result.mode).toBe('full')
    expect(result.reasons.join('\n')).toContain(path)
  })

  it('takes the full set for a deleted or renamed module', () => {
    expect(plan([{ status: 'D', path: 'src/main/controllers/DebugMonitor.ts' }]).mode).toBe('full')
    expect(plan([{ status: 'R', path: 'src/main/old.ts' }]).mode).toBe('full')
  })

  it('leaves a deleted file out of the files it lints and tests', () => {
    const result = plan([
      { status: 'D', path: 'src/main/controllers/DebugMonitor.ts' },
      { status: 'M', path: 'src/main/controllers/ControllerManager.ts' },
    ])

    expect(result.lintFiles).toEqual(['src/main/controllers/ControllerManager.ts'])
    expect(result.testFiles).toEqual(['src/main/controllers/ControllerManager.ts'])
  })

  it('checks a renamed file under its new path only', () => {
    const result = plan(
      parseNameStatus('R096\tsrc/renderer/src/pages/Old.tsx\tsrc/renderer/src/pages/New.tsx\n'),
    )

    expect(result.formatFiles).toEqual(['src/renderer/src/pages/New.tsx'])
    expect(result.lintFiles).toEqual(['src/renderer/src/pages/New.tsx'])
    expect(result.testFiles).toEqual(['src/renderer/src/pages/New.tsx'])
    expect(result.typecheckProjects).toEqual(['web', 'test'])
  })

  it('stays quick for the size and type-escape budgets, which it runs itself', () => {
    expect(plan(modified('metrics/size-budget.txt', 'metrics/type-escape-budget.txt')).mode).toBe(
      'quick',
    )
  })

  it('runs the dependency checks only when a package file or the override reasons change', () => {
    expect(plan(modified('package-lock.json')).dependencyChecks).toBe(true)
    expect(plan(modified('tools/override-reasons.json')).dependencyChecks).toBe(true)
    expect(plan(modified('src/main/menu.ts')).dependencyChecks).toBe(false)
  })

  it('runs the cue sim check for a bundled data, fingerprint or known-gaps change', () => {
    expect(plan(modified('resources/defaults/node-data/cues/yarg/yarg-fade.json')).cueSim).toBe(
      true,
    )
    expect(plan(modified('metrics/cue-sim-fingerprints.txt')).cueSim).toBe(true)
    expect(plan(modified('metrics/cue-sim-known-gaps.txt')).cueSim).toBe(true)
    expect(plan(modified('src/main/menu.ts', 'metrics/size-budget.txt')).cueSim).toBe(false)
  })

  it('runs the cue sim check for an engine source or cue sim tool change', () => {
    expect(plan(modified('src/photonics-dmx/controllers/sequencer/Sequencer.ts')).cueSim).toBe(true)
    expect(plan(modified('src/photonics-dmx/sim/CueSimulator.ts')).cueSim).toBe(true)
    expect(plan(modified('tools/cueSimCore.cjs')).cueSim).toBe(true)
    expect(plan(modified('tools/cue-sim-check.mjs')).cueSim).toBe(true)
    expect(plan(modified('tools/cue-sim-worker.cjs')).cueSim).toBe(true)
  })

  it('runs the cue sim check for a shared module the cue sim imports', () => {
    for (const path of [
      'src/shared/cueGroupWeights.ts',
      'src/shared/clockRate.ts',
      'src/shared/cueConsistencyWindow.ts',
    ]) {
      expect(plan(modified(path)).cueSim).toBe(true)
    }
  })

  it('runs the cue sim check for exactly the source the cue sim reaches', () => {
    expect(planChecks(modified('src/shared/a.ts'), new Set(['src/shared/a.ts'])).cueSim).toBe(true)
    expect(planChecks(modified('src/shared/a.ts'), new Set(['src/shared/b.ts'])).cueSim).toBe(false)
  })

  it('leaves the cue sim check out for an engine test change', () => {
    const tests = modified(
      'src/photonics-dmx/tests/processors/AudioCueProcessor.idle.test.ts',
      'src/photonics-dmx/tests/helpers/lightRig.ts',
    )

    expect(plan(tests).cueSim).toBe(false)
  })

  it('runs the cueVersion manifest check for a bundled data or manifest change', () => {
    expect(plan(modified('metrics/cue-versions.txt')).cueVersions).toBe(true)
    expect(plan(modified('resources/defaults/node-data/effects/yarg-flash.json')).cueVersions).toBe(
      true,
    )
    expect(plan(modified('src/main/menu.ts', 'metrics/size-budget.txt')).cueVersions).toBe(false)
  })

  it('runs the knip budget for a knip budget, knip configuration or package manifest change', () => {
    expect(plan(modified('metrics/knip-budget.txt')).knip).toBe(true)
    expect(plan(modified('knip.jsonc')).knip).toBe(true)
    expect(plan(modified('package.json')).knip).toBe(true)
  })

  it.each([
    ['src/main/menu.ts'],
    ['src/renderer/src/pages/Status.tsx'],
    ['src/main/tests/menu.test.ts'],
    ['tools/size-budget.mjs'],
  ])('runs the knip budget when the code file %s changes', (path) => {
    expect(plan(modified(path)).knip).toBe(true)
  })

  it('runs the knip budget for a deleted code file', () => {
    expect(plan([{ status: 'D', path: 'src/main/controllers/DebugMonitor.ts' }]).knip).toBe(true)
  })

  it('leaves the knip budget out when no code changes', () => {
    expect(plan(modified('README.md', 'metrics/size-budget.txt')).knip).toBe(false)
  })

  it('formats data and docs files but lints and tests only code', () => {
    const result = plan(modified('README.md', 'src/shared/ipcChannels.ts', 'docs/notes.md'))

    expect(result.formatFiles).toEqual(['README.md', 'src/shared/ipcChannels.ts'])
    expect(result.lintFiles).toEqual(['src/shared/ipcChannels.ts'])
    expect(result.testFiles).toEqual(['src/shared/ipcChannels.ts'])
  })

  it('typechecks each project in a fixed order, once', () => {
    const result = plan(modified('src/renderer/src/App.tsx', 'src/main/menu.ts'))

    expect(result.typecheckProjects).toEqual(['node', 'web', 'test'])
  })
})

describe('importClosure', () => {
  const files: Record<string, string> = {
    'src/sim/Entry.ts': [
      "import { a } from './a'",
      "export { b } from '../lib'",
      "import type { C } from './types/c'",
      "import { join } from 'node:path'",
      "const d = require('./d.json')",
    ].join('\n'),
    'src/sim/a.ts': "import { Entry } from './Entry'\nimport './view'",
    'src/sim/view.tsx': 'export const view = 1',
    'src/lib/index.ts': "export * from './b'",
    'src/lib/b.ts': 'export const b = 1',
    'src/sim/types/c.ts': 'export type C = number',
    'src/sim/d.json': '{}',
    'src/sim/unused.ts': 'export const unused = 1',
  }
  const read = (path: string): string | null => files[path] ?? null

  it('follows relative imports, re-exports and requires through every extension and index', () => {
    expect([...importClosure('src/sim/Entry.ts', read)].sort()).toEqual([
      'src/lib/b.ts',
      'src/lib/index.ts',
      'src/sim/Entry.ts',
      'src/sim/a.ts',
      'src/sim/d.json',
      'src/sim/types/c.ts',
      'src/sim/view.tsx',
    ])
  })

  it('reaches nothing from an entry that does not exist', () => {
    expect(importClosure('src/sim/Missing.ts', read).size).toBe(0)
  })

  it("reaches the shared modules the repository's cue simulator imports and none of its tests", () => {
    expect(cueSimSources).toContain(CUE_SIM_ENTRY)
    expect(cueSimSources).toContain('src/photonics-dmx/controllers/sequencer/Sequencer.ts')
    expect(cueSimSources).toContain('src/shared/cueGroupWeights.ts')
    expect([...cueSimSources].filter((path) => /(?:^|\/)tests\/|\.test\./.test(path))).toEqual([])
  })
})

describe('the signing tests', () => {
  it.each([['README.md'], ['src/main/index.ts'], ['tools/size-budget.mjs']])(
    'run for a change to %s',
    (path) => {
      expect(plan(modified(path)).signingTests).toEqual([
        'src/main/tests/tooling/codeSigningCore.test.ts',
        'src/main/tests/tooling/packageUnsignedCore.test.ts',
      ])
    },
  )
})

describe('projectsFor', () => {
  it.each([
    ['src/renderer/src/pages/Status.tsx', ['web', 'test']],
    ['src/main/menu.ts', ['node', 'test']],
    ['src/preload/index.ts', ['node', 'test']],
    ['src/preload/index.d.ts', ['node', 'web', 'test']],
    ['src/photonics-dmx/controllers/DmxPublisher.ts', ['node', 'web', 'test']],
    ['src/services/configuration/ConfigFile.ts', ['node', 'web', 'test']],
    ['src/shared/ipcChannels.ts', ['node', 'web', 'test']],
    ['src/main/tests/menu.test.ts', ['test']],
    ['src/photonics-dmx/tests/helpers/rb3StreamHarness.ts', ['test']],
    ['src/renderer/src/components/AppPageRouter.test.tsx', ['test']],
    ['README.md', []],
  ])('compiles %s under %j', (path, projects) => {
    expect(projectsFor(path)).toEqual(projects)
  })
})

describe('parseNameStatus', () => {
  it('reads plain rows and splits a rename into the old path and the new one', () => {
    const text = [
      'M\tsrc/main/menu.ts',
      'A\ttools/verify-quick.mjs',
      'D\tsrc/photonics-dmx/controllers/sequencer/DebugMonitor.ts',
      'R087\tsrc/main/old.ts\tsrc/main/new.ts',
      '',
    ].join('\n')

    expect(parseNameStatus(text)).toEqual([
      { status: 'M', path: 'src/main/menu.ts' },
      { status: 'A', path: 'tools/verify-quick.mjs' },
      { status: 'D', path: 'src/photonics-dmx/controllers/sequencer/DebugMonitor.ts' },
      { status: 'R', path: 'src/main/old.ts' },
      { status: 'A', path: 'src/main/new.ts' },
    ])
  })
})

describe('pushGateSteps', () => {
  const hook = [
    'pushed=$(cat)',
    '# The checks read the working tree.',
    'printf \'%s\\n\' "$pushed" | npm run pushed:check && npm run lint:check && ' +
      'npx electron-vite build && npm run knip:budget && npm run cue-sim:check && ' +
      'printf \'%s\\n\' "$pushed" | npm run coverage:check -- --pushed && ' +
      'npm run audit:check && npm run test:coverage -- --randomize',
  ].join('\n')

  it('runs each check the hook chains, in order', () => {
    const gate: PushGate = pushGateSteps(hook)

    expect(gate.steps.map(({ command, args }) => [command, ...args].join(' '))).toEqual([
      'npm run lint:check',
      'npx electron-vite build',
      'npm run knip:budget',
      'npm run cue-sim:check',
      'npm run coverage:check',
      'npm run audit:check',
      'npm run test:coverage -- --randomize',
    ])
  })

  it('skips the pushed-commit check and runs the coverage guard on the working tree', () => {
    const gate: PushGate = pushGateSteps(hook)

    expect(gate.skipped).toEqual([
      { name: 'npm run pushed:check', reason: 'it reads the refs of a push from stdin' },
    ])
    expect(gate.steps.find((step) => step.name === 'npm run coverage:check')?.note).toBe(
      'run over the working tree, without the refs of a push',
    )
  })

  it("reads the repository's pre-push hook into the checks a push runs", () => {
    const text = readFileSync(join(__dirname, '../../../../.husky/pre-push'), 'utf8')
    const names = pushGateSteps(text).steps.map((step: Step) => step.name)

    expect(names).toEqual(
      expect.arrayContaining([
        'npm run lint:check',
        'npm run format:check',
        'npm run type-escape:budget -- --typecheck',
        'npm run knip:budget',
        'npm run cue-sim:check',
        'npm run cue-version:manifest',
        'npm run coverage:check',
        'npm test -- --randomize',
      ]),
    )
  })

  it('runs every npm script the CI source checks run, apart from the CI-only ones', () => {
    const workflow = readFileSync(join(repository, '.github/workflows/verify.yml'), 'utf8')
    const ci = [
      ...workflow.matchAll(/^\s+run: (npm run [\w:-]+(?: -- (?:--[\w-]+ ?)+)?)\s*$/gm),
    ].map((match) => match[1])
    const hook = readFileSync(join(repository, '.husky/pre-push'), 'utf8')
    const names = pushGateSteps(hook).steps.map((step: Step) => step.name)

    const ciOnly = [
      'npm run bundle-deps:check',
      'npm run lockfile:check',
      'npm run overrides:check',
      'npm run audit:check',
    ]
    expect(ci).toContain('npm run cue-version:manifest')
    expect(ci).toEqual(expect.arrayContaining(ciOnly))
    expect(names).toEqual(expect.arrayContaining(ci.filter((name) => !ciOnly.includes(name))))
  })
})

describe('verify-quick command', () => {
  const dirs: string[] = []

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  /**
   * Loaded before the tool: the process reads as Windows, and each step it starts is logged and
   * fails to spawn, as Node fails a `.cmd` it cannot run.
   */
  const fakeWindows = (log: string): string => `
    import { syncBuiltinESMExports } from 'node:module'
    import { appendFileSync } from 'node:fs'
    import childProcess from 'node:child_process'
    Object.defineProperty(process, 'platform', { value: 'win32' })
    childProcess.spawnSync = (command, args, options) => {
      appendFileSync(${JSON.stringify(log)}, JSON.stringify({ command, shell: options.shell }))
      return { status: null, error: new Error('spawnSync ' + command + ' EINVAL') }
    }
    syncBuiltinESMExports()
  `

  const runOnWindows = () => {
    const dir = mkdtempSync(join(tmpdir(), 'verify-quick-'))
    dirs.push(dir)
    mkdirSync(join(dir, 'tools'))
    for (const tool of ['verify-quick.mjs', 'verifyQuickCore.cjs']) {
      copyFileSync(join(__dirname, '../../../../tools', tool), join(dir, 'tools', tool))
    }
    const env = gitFreeEnv()
    execFileSync('git', ['init', '-q'], { cwd: dir, env })
    mkdirSync(join(dir, 'src'))
    writeFileSync(join(dir, 'src/index.ts'), 'export const one = 1\n')
    execFileSync('git', ['add', 'src/index.ts'], { cwd: dir, env })
    const log = join(dir, 'spawned.json')
    const result = spawnSync(
      process.execPath,
      [
        '--import',
        `data:text/javascript,${encodeURIComponent(fakeWindows(log))}`,
        'tools/verify-quick.mjs',
      ],
      { cwd: dir, env, encoding: 'utf8' },
    )
    return {
      status: result.status,
      stderr: result.stderr,
      spawned: JSON.parse(readFileSync(log, 'utf8')),
    }
  }

  it('starts each step through a shell on Windows', () => {
    const { spawned } = runOnWindows()

    expect(spawned).toEqual({ command: 'npx.cmd', shell: true })
  })

  it('names why a step could not start', () => {
    const { status, stderr } = runOnWindows()

    expect(status).toBe(1)
    expect(stderr).toContain('verify:quick failed at prettier')
    expect(stderr).toContain('spawnSync npx.cmd EINVAL')
  })
})
