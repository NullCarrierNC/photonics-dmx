import { afterEach, beforeEach, describe, expect, it } from '@jest/globals'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gitFreeEnv } from '../helpers/gitFreeEnv'

const REPO = join(__dirname, '../../../..')
const TOOLS = ['pushed-tree-check.mjs', 'pushedTreeCore.cjs', 'coverageThresholdCore.cjs']
const ZERO = '0'.repeat(40)

const env = gitFreeEnv()
let repo: string

function git(...args: string[]): string {
  return execFileSync(
    'git',
    [
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.invalid',
      '-c',
      'commit.gpgsign=false',
      '-c',
      `core.hooksPath=${join(repo, 'no-hooks')}`,
      ...args,
    ],
    { cwd: repo, env, encoding: 'utf8' },
  ).trim()
}

function check(stdin: string) {
  const result = spawnSync(process.execPath, ['tools/pushed-tree-check.mjs'], {
    cwd: repo,
    input: stdin,
    encoding: 'utf8',
    env: { ...env, NODE_PATH: join(REPO, 'node_modules') },
  })
  return { status: result.status, out: `${result.stdout}${result.stderr}` }
}

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'pushed-tree-check-'))
  mkdirSync(join(repo, 'tools'))
  for (const file of TOOLS) copyFileSync(join(REPO, 'tools', file), join(repo, 'tools', file))
  writeFileSync(join(repo, 'README'), 'one\n')
  git('init', '--quiet', '-b', 'development')
  git('add', '.')
  git('commit', '--quiet', '--no-verify', '-m', 'one')
})

afterEach(() => {
  rmSync(repo, { recursive: true, force: true })
})

describe('pushed-tree-check', () => {
  it('passes a push of HEAD from a clean tree', () => {
    const head = git('rev-parse', 'HEAD')

    const { status } = check(`refs/heads/development ${head} refs/heads/development ${ZERO}\n`)

    expect(status).toBe(0)
  })

  it.each([
    ['an empty feed', ''],
    ['a feed of other text', 'not a push\n'],
  ])('refuses a push from %s', (_, stdin) => {
    const { status, out } = check(stdin)

    expect(status).toBe(1)
    expect(out).toContain('the push on stdin holds no')
  })

  it('passes a push that only deletes a remote branch', () => {
    const head = git('rev-parse', 'HEAD')

    const { status } = check(`(delete) ${ZERO} refs/heads/gone ${head}\n`)

    expect(status).toBe(0)
  })
})
