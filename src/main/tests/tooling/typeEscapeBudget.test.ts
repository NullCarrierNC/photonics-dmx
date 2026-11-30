import { afterEach, beforeEach, describe, expect, it } from '@jest/globals'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gitFreeEnv } from '../helpers/gitFreeEnv'

const REPO = join(__dirname, '../../../..')
const TOOLS = [
  'type-escape-budget.mjs',
  'ruleBudgetCore.mjs',
  'committableFiles.mjs',
  'ruleReportsCore.cjs',
  'countBudgetCore.cjs',
  'typeEscapesCore.cjs',
]
const BUDGET = 'metrics/type-escape-budget.txt'

let dir: string

/** Records `escapes`, `never-casts` and `unchecked-casts` as the budget file holds them. */
function budget(escapes: number, neverCasts: number, uncheckedCasts = 0): void {
  writeFileSync(
    join(dir, BUDGET),
    `escapes ${escapes}\nnever-casts ${neverCasts}\nunchecked-casts ${uncheckedCasts}\nAuto-generated\n`,
  )
}

function source(text: string): void {
  writeFileSync(join(dir, 'src', 'example.ts'), `${text}\n`)
}

function run(...args: string[]): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, ['tools/type-escape-budget.mjs', ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...gitFreeEnv(), NODE_PATH: join(REPO, 'node_modules') },
  })
  return { status: result.status, stdout: result.stdout, stderr: result.stderr }
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'type-escape-budget-'))
  mkdirSync(join(dir, 'tools'))
  mkdirSync(join(dir, 'src'))
  mkdirSync(join(dir, 'metrics'))
  for (const file of TOOLS) copyFileSync(join(REPO, 'tools', file), join(dir, 'tools', file))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('type-escape budget', () => {
  it('holds casts through unknown and single casts to never to their own counts', () => {
    source('const a = x as unknown as number\nconst b = y as never')
    budget(1, 1)

    const result = run()

    expect(result.status).toBe(0)
    expect(result.stdout).toContain('Type escapes: 1 (budget 1) - ok')
    expect(result.stdout).toContain('Type never-casts: 1 (budget 1) - ok')
  })

  it('fails when a single cast to never is added, naming never-casts', () => {
    source('const a = x as unknown as number\nconst b = y as never\nconst c = z as never')
    budget(1, 1)

    const result = run()

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Type never-casts count 2 exceeds budget 1')
  })

  it('holds single casts to any and casts of an any or unknown value to their own count', () => {
    source(
      [
        'declare const u: unknown',
        'const a = u as number',
        "const b = JSON.parse('1') as number",
        'const c = 1 as any',
      ].join('\n'),
    )
    budget(0, 0, 2)

    const result = run()

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Type unchecked-casts count 3 exceeds budget 2')
  })

  it('types a file by the tsconfig project that holds it', () => {
    writeFileSync(join(dir, 'src', 'shared.ts'), 'export const load = (): any => 1\n')
    source("import { load } from '@lib/shared'\nconst a = load() as number")
    const project = {
      compilerOptions: { baseUrl: '.', paths: { '@lib/*': ['src/*'] } },
      include: ['src/**/*'],
    }
    writeFileSync(join(dir, 'tsconfig.node.json'), JSON.stringify(project))
    budget(0, 0, 1)

    const result = run()

    expect(result.stderr).toBe('')
    expect(result.stdout).toContain('Type unchecked-casts: 1 (budget 1) - ok')
  })

  it('fails --typecheck on a compile error before counting', () => {
    source('const a: number = "text"')
    writeFileSync(join(dir, 'tsconfig.node.json'), JSON.stringify({ include: ['src/**/*'] }))
    budget(0, 0)

    const result = run('--typecheck')

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('TS2322')
    expect(result.stderr).toContain('Typecheck: 1 error')
    expect(result.stdout).not.toContain('Type escapes')
  })

  it('passes --typecheck on a clean project and counts the escapes', () => {
    source('const a: number = 1\nexport { a }')
    writeFileSync(join(dir, 'tsconfig.node.json'), JSON.stringify({ include: ['src/**/*'] }))
    budget(0, 0)

    const result = run('--typecheck')

    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('Typecheck: tsconfig.node.json clean')
    expect(result.stdout).toContain('Type escapes: 0 (budget 0) - ok')
  })

  it('refuses a budget file that records one count', () => {
    source('const a = x as unknown as number')
    writeFileSync(join(dir, BUDGET), '1\n')

    const result = run()

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('`escapes <count>`, `never-casts <count>`')
  })

  it('creates a missing budget with --init when the shell exports a GIT_DIR that commits one', () => {
    const decoy = mkdtempSync(join(tmpdir(), 'type-escape-decoy-'))
    const gitConfig = join(decoy, '.gitconfig-empty')
    writeFileSync(gitConfig, '')
    const env = {
      ...gitFreeEnv(),
      GIT_CONFIG_GLOBAL: gitConfig,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Fixture',
      GIT_AUTHOR_EMAIL: 'fixture@example.test',
      GIT_COMMITTER_NAME: 'Fixture',
      GIT_COMMITTER_EMAIL: 'fixture@example.test',
    }
    const git = (...args: string[]): void => {
      execFileSync('git', args, { cwd: decoy, env, stdio: 'ignore' })
    }
    git('init', '-q')
    mkdirSync(join(decoy, 'metrics'))
    writeFileSync(join(decoy, BUDGET), 'escapes 0\nnever-casts 0\nunchecked-casts 0\n')
    git('add', BUDGET)
    git('commit', '-q', '-m', 'budget')
    source('const a = 1')
    const exported = process.env.GIT_DIR
    process.env.GIT_DIR = join(decoy, '.git')
    try {
      const result = run('--init')

      expect(result.stderr).toBe('')
      expect(result.status).toBe(0)
      expect(existsSync(join(dir, BUDGET))).toBe(true)
    } finally {
      if (exported === undefined) delete process.env.GIT_DIR
      else process.env.GIT_DIR = exported
      rmSync(decoy, { recursive: true, force: true })
    }
  })
})
