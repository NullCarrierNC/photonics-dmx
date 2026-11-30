import { afterEach, describe, expect, it } from '@jest/globals'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { gitFreeEnv } from '../helpers/gitFreeEnv'
import { trackOrigin } from '../helpers/trackOrigin'

const repository = join(__dirname, '../../../..')
const TOOLS = ['coverage-threshold-check.mjs', 'coverageThresholdCore.cjs']
const ZERO = '0'.repeat(40)

const jestConfig = (statements: number): string =>
  `module.exports = { coverageThreshold: { global: { statements: ${statements} } } }\n`

const manifest = JSON.stringify({ scripts: { 'test:coverage': 'jest --coverage' } })

const fixtures: string[] = []

afterEach(() => {
  for (const dir of fixtures.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** A repository holding the guard, with one commit on `branch` that sets the threshold to 80. */
function fixture(branch = 'development') {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'coverage-guard-')))
  fixtures.push(dir)
  const gitConfig = join(dir, '.gitconfig-empty')
  writeFileSync(gitConfig, '')
  const env: NodeJS.ProcessEnv = {
    ...gitFreeEnv(),
    GIT_CONFIG_GLOBAL: gitConfig,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Fixture',
    GIT_AUTHOR_EMAIL: 'fixture@example.test',
    GIT_COMMITTER_NAME: 'Fixture',
    GIT_COMMITTER_EMAIL: 'fixture@example.test',
  }
  delete env.COVERAGE_BASE_REF

  const git = (...args: string[]): string =>
    execFileSync('git', args, { cwd: dir, env, encoding: 'utf8' }).trim()
  const write = (files: Record<string, string>): void => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true })
      writeFileSync(join(dir, path), text)
    }
  }
  const commit = (files: Record<string, string>): string => {
    write(files)
    git('add', '-A')
    git('commit', '-q', '-m', 'change')
    return git('rev-parse', 'HEAD')
  }

  for (const tool of TOOLS) {
    mkdirSync(join(dir, 'tools'), { recursive: true })
    copyFileSync(join(repository, 'tools', tool), join(dir, 'tools', tool))
  }
  symlinkSync(join(repository, 'node_modules'), join(dir, 'node_modules'), 'junction')
  git('init', '-q', '-b', branch)
  commit({
    '.gitignore': 'node_modules\n.gitconfig-empty\n',
    'package.json': manifest,
    'jest.config.js': jestConfig(80),
    'src/index.ts': 'export const one = 1\n',
  })

  const run = (baseRef?: string, pushed?: string) => {
    const result = spawnSync(
      process.execPath,
      ['tools/coverage-threshold-check.mjs', ...(pushed === undefined ? [] : ['--pushed'])],
      {
        cwd: dir,
        env: baseRef === undefined ? env : { ...env, COVERAGE_BASE_REF: baseRef },
        input: pushed ?? '',
        encoding: 'utf8',
      },
    )
    return { status: result.status, out: `${result.stdout}${result.stderr}` }
  }

  return { dir, git, write, commit, run }
}

describe('coverage-threshold-check against the base CI names', () => {
  it('holds HEAD to the release before it when COVERAGE_BASE_REF names a commit the clone lacks', () => {
    const repo = fixture()
    repo.git('tag', 'v1.0.0')
    repo.commit({ 'jest.config.js': jestConfig(70) })

    const { status, out } = repo.run('deadbeef'.repeat(5))

    expect(status).toBe(1)
    expect(out).toContain('COVERAGE_BASE_REF names deadbeef, which this clone does not have')
    expect(out).toContain(
      'the working tree: global statements threshold 70 is below the base 80, against the release before HEAD (v1.0.0)',
    )
  })

  it('passes against the release before HEAD when COVERAGE_BASE_REF names a commit the clone lacks', () => {
    const repo = fixture()
    repo.git('tag', 'v1.0.0')
    repo.commit({ 'jest.config.js': jestConfig(85) })

    const { status, out } = repo.run('deadbeef'.repeat(5))

    expect(status).toBe(0)
    expect(out).toContain('the release before HEAD (v1.0.0)')
  })

  it('holds a new branch to where it meets development', () => {
    const repo = fixture()
    repo.git('checkout', '-q', '-b', 'feature')
    repo.commit({ 'jest.config.js': jestConfig(70) })

    const { status, out } = repo.run(ZERO)

    expect(status).toBe(1)
    expect(out.match(/threshold 70 is below the base 80, against .*/g)).toEqual([
      expect.stringContaining('against where HEAD meets development'),
    ])
  })

  it('holds a tag on development to the release tag before it', () => {
    const repo = fixture()
    repo.git('tag', 'v1.0.0')
    repo.commit({ 'jest.config.js': jestConfig(70) })
    repo.git('tag', 'v1.1.0')

    const { status, out } = repo.run(ZERO)

    expect(status).toBe(1)
    expect(out).toContain(
      'the working tree: global statements threshold 70 is below the base 80, against the release before HEAD (v1.0.0)',
    )
  })

  it('holds a tag off development to the release tag before it', () => {
    const repo = fixture()
    repo.git('tag', 'v1.0.0')
    repo.git('branch', 'main')
    repo.commit({ 'jest.config.js': jestConfig(70) })
    repo.git('checkout', '-q', 'main')
    repo.git('merge', '-q', '--no-ff', '--no-edit', 'development')

    const { status, out } = repo.run(ZERO)

    expect(status).toBe(1)
    expect(out).toContain(
      'the working tree: global statements threshold 70 is below the base 80, against the release before HEAD (v1.0.0)',
    )
  })

  it('fails a tag on development with no release before it', () => {
    const repo = fixture()
    repo.commit({ 'src/index.ts': 'export const two = 2\n' })

    const { status, out } = repo.run(ZERO)

    expect(status).toBe(1)
    expect(out).toContain(
      'the working tree: found no commit at the release before HEAD to compare with',
    )
  })

  it('holds a pushed tag to the release tag before it', () => {
    const repo = fixture()
    repo.git('tag', 'v1.0.0')
    repo.commit({ 'jest.config.js': jestConfig(70) })
    repo.git('tag', '--annotate', '--message', 'Beta', 'v1.1.0')
    const tag = repo.git('rev-parse', 'v1.1.0')

    const { status, out } = repo.run(
      undefined,
      `refs/tags/v1.1.0 ${tag} refs/tags/v1.1.0 ${ZERO}\n`,
    )

    expect(status).toBe(1)
    expect(out).toContain(
      'refs/tags/v1.1.0: global statements threshold 70 is below the base 80, against the release before it (v1.0.0)',
    )
  })

  it('fails a pushed tag with no release before it', () => {
    const repo = fixture()
    repo.git('tag', 'v1.0.0')

    const { status, out } = repo.run(
      undefined,
      `refs/tags/v1.0.0 ${repo.git('rev-parse', 'HEAD')} refs/tags/v1.0.0 ${ZERO}\n`,
    )

    expect(status).toBe(1)
    expect(out).toContain(
      'refs/tags/v1.0.0: found no commit at the release before it to compare with',
    )
  })

  it('passes a push held to the commit before it with nothing loosened', () => {
    const repo = fixture()
    const before = repo.git('rev-parse', 'HEAD')
    repo.commit({ 'jest.config.js': jestConfig(85) })

    const { status, out } = repo.run(before)

    expect(status).toBe(0)
    expect(out).toContain('where HEAD meets COVERAGE_BASE_REF')
  })
})

describe('coverage-threshold-check at the tip of development', () => {
  /** Releases v1.0.0, then commits a lower threshold. */
  const loosenedTip = (): ReturnType<typeof fixture> => {
    const repo = fixture()
    repo.git('tag', 'v1.0.0')
    repo.commit({ 'jest.config.js': jestConfig(70) })
    return repo
  }

  it('holds development with no upstream to the release before HEAD', () => {
    const repo = loosenedTip()

    const { status, out } = repo.run()

    expect(status).toBe(1)
    expect(out).toContain(
      'the working tree: global statements threshold 70 is below the base 80, against the release before HEAD (v1.0.0)',
    )
  })

  it('holds a detached tip to origin/development behind it', () => {
    const repo = loosenedTip()
    repo.git('update-ref', 'refs/remotes/origin/development', 'v1.0.0')
    repo.git('checkout', '-q', '--detach')

    const { status, out } = repo.run()

    expect(status).toBe(1)
    expect(out).toContain('against where HEAD meets origin/development')
  })

  it('holds development right after a push to the release before HEAD', () => {
    const repo = loosenedTip()
    trackOrigin(repo.git, repo.dir, repo.git('rev-parse', 'HEAD'))

    const { status, out } = repo.run()

    expect(status).toBe(1)
    expect(out).toContain('against the release before HEAD (v1.0.0)')
  })

  it('holds a release tagged at the tip to the release before it', () => {
    const repo = loosenedTip()
    repo.git('tag', 'v1.1.0')

    const { status, out } = repo.run()

    expect(status).toBe(1)
    expect(out).toContain('against the release before HEAD (v1.0.0)')
  })

  it('holds a trial merge to the development tip it merges into', () => {
    const repo = fixture()
    repo.git('checkout', '-q', '-b', 'fix')
    repo.commit({ 'jest.config.js': jestConfig(70) })
    repo.git('checkout', '-q', '--detach', 'development')
    repo.git('merge', '-q', '--no-ff', '--no-edit', 'fix')

    const { status, out } = repo.run()

    expect(status).toBe(1)
    expect(out).toContain('against where HEAD meets development')
  })
})

describe('coverage-threshold-check without a branch base', () => {
  it('fails a local run when HEAD meets no upstream or development', () => {
    const repo = fixture('trunk')

    const { status, out } = repo.run()

    expect(status).toBe(1)
    expect(out).toContain(
      'the working tree: found no commit at the release before HEAD to compare with',
    )
  })

  it('fails a pushed ref the remote lacks when it meets no upstream or development', () => {
    const repo = fixture('trunk')
    const head = repo.git('rev-parse', 'HEAD')

    const { status, out } = repo.run(
      undefined,
      `refs/heads/trunk ${head} refs/heads/trunk ${ZERO}\n`,
    )

    expect(status).toBe(1)
    expect(out).toContain(
      'refs/heads/trunk: found no commit at the release before it to compare with',
    )
  })
})

describe('coverage-threshold-check on a push feed', () => {
  it.each([
    ['an empty feed', ''],
    ['a feed of other text', 'not a push\n'],
  ])('fails a push from %s', (_, feed) => {
    const repo = fixture()

    const { status, out } = repo.run(undefined, feed)

    expect(status).toBe(1)
    expect(out).toContain('the push on stdin holds no')
  })

  it('passes a push that only deletes a remote branch', () => {
    const repo = fixture()
    const head = repo.git('rev-parse', 'HEAD')

    const { status } = repo.run(undefined, `(delete) ${ZERO} refs/heads/gone ${head}\n`)

    expect(status).toBe(0)
  })
})

describe('coverage-threshold-check on a base it cannot read', () => {
  it('fails when git cannot read the base config', () => {
    const repo = fixture()
    const before = repo.git('rev-parse', 'HEAD')
    repo.commit({ 'jest.config.js': jestConfig(85) })
    const blob = repo.git('rev-parse', `${before}:jest.config.js`)
    rmSync(join(repo.dir, '.git/objects', blob.slice(0, 2), blob.slice(2)))

    const { status, out } = repo.run(before)

    expect(status).toBe(1)
    expect(out).toContain(
      `git could not read jest.config.js at ${before.slice(0, 8)}, against where HEAD meets COVERAGE_BASE_REF`,
    )
  })

  it('fails when no base has a config to compare with', () => {
    const repo = fixture()
    repo.git('rm', '-q', 'jest.config.js')
    repo.git('commit', '-q', '-m', 'drop the config')
    repo.git('tag', 'v1.0.0')
    repo.commit({ 'src/index.ts': 'export const two = 2\n' })
    repo.write({ 'jest.config.js': jestConfig(80) })

    const { status, out } = repo.run()

    expect(status).toBe(1)
    expect(out).toContain('Coverage settings: no base has a jest.config.js to compare with')
  })
})

describe('coverage-threshold-check against the config Jest runs with', () => {
  it('fails a config that reads a lower threshold under jest --coverage', () => {
    const repo = fixture()
    const config =
      "module.exports = { coverageThreshold: { global: { statements: process.argv.includes('--coverage') ? 0 : 80 } } }\n"
    repo.commit({ 'jest.config.js': config })

    const { status, out } = repo.run()

    expect(status).toBe(1)
    expect(out).toContain(
      'the working tree: jest.config.js: coverageThreshold is {"global":{"statements":0}} under Jest, and {"global":{"statements":80}} as the guard reads it',
    )
  })
})

describe('coverage-threshold-check on the tests Jest runs', () => {
  it('fails a script that narrows the tests against the last commit', () => {
    const repo = fixture()
    repo.write({
      'package.json': JSON.stringify({
        scripts: { 'test:coverage': 'jest --coverage --selectProjects engine' },
      }),
    })

    const { status, out } = repo.run()

    expect(status).toBe(1)
    expect(out).toContain(
      'the working tree: package.json test:coverage passes --selectProjects=engine to Jest, against the last commit',
    )
  })

  it('passes a pushed hook that runs the tests without coverage', () => {
    const repo = fixture()
    const remote = repo.commit({ '.husky/pre-push': 'npm run test:coverage -- --randomize\n' })
    const head = repo.commit({ '.husky/pre-push': 'npm test -- --randomize\n' })

    const { status, out } = repo.run(
      undefined,
      `refs/heads/development ${head} refs/heads/development ${remote}\n`,
    )

    expect(out).not.toContain('does not run Jest with coverage')
    expect(status).toBe(0)
  })

  it('fails a pushed workflow that runs the tests without coverage', () => {
    const repo = fixture()
    const workflow = (command: string): string =>
      `jobs:\n  test:\n    steps:\n      - run: ${command}\n`
    const remote = repo.commit({
      '.github/workflows/verify.yml': workflow('npm run test:coverage'),
    })
    const head = repo.commit({ '.github/workflows/verify.yml': workflow('npm test') })

    const { status, out } = repo.run(
      undefined,
      `refs/heads/development ${head} refs/heads/development ${remote}\n`,
    )

    expect(status).toBe(1)
    expect(out).toContain(
      'refs/heads/development: .github/workflows/verify.yml does not run Jest with coverage, and the base does, against refs/heads/development on the remote',
    )
  })

  it('fails a pushed hook that narrows the tests against the remote', () => {
    const repo = fixture()
    const remote = repo.commit({ '.husky/pre-push': 'npm run test:coverage -- --randomize\n' })
    const head = repo.commit({
      '.husky/pre-push': 'npm run test:coverage -- --randomize --shard=1/2\n',
    })

    const { status, out } = repo.run(
      undefined,
      `refs/heads/development ${head} refs/heads/development ${remote}\n`,
    )

    expect(status).toBe(1)
    expect(out).toContain(
      'refs/heads/development: .husky/pre-push passes --shard=1/2 to Jest, against refs/heads/development on the remote',
    )
  })
})

describe('coverage-threshold-check fixture repository', () => {
  it('keeps its git work in its own repository when the shell exports GIT_DIR', () => {
    const decoy = realpathSync(mkdtempSync(join(tmpdir(), 'coverage-guard-decoy-')))
    fixtures.push(decoy)
    const exported = process.env.GIT_DIR
    process.env.GIT_DIR = decoy
    try {
      const repo = fixture()

      expect(existsSync(join(decoy, 'HEAD'))).toBe(false)
      expect(repo.git('log', '--format=%s')).toBe('change')
    } finally {
      if (exported === undefined) delete process.env.GIT_DIR
      else process.env.GIT_DIR = exported
    }
  })
})
