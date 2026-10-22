import { afterEach, describe, expect, it } from '@jest/globals'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gitFreeEnv } from '../helpers/gitFreeEnv'

const REPO = join(__dirname, '../../../..')
const TOOL = 'tools/release-tag-check.mjs'

describe('release-tag-check', () => {
  const dirs: string[] = []
  const env = gitFreeEnv()
  delete env.RELEASE_TAG

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  /**
   * A clone detached at a commit that sets package.json to `version`, held by `origin/side` and by
   * each ref in `mainline`. The other mainline refs stay on the commit before it.
   */
  const clone = (version: string, mainline: string[]): string => {
    const dir = mkdtempSync(join(tmpdir(), 'release-tag-'))
    dirs.push(dir)
    const git = (...args: string[]): string =>
      execFileSync(
        'git',
        [
          '-c',
          'user.name=Test',
          '-c',
          'user.email=test@example.invalid',
          '-c',
          'commit.gpgsign=false',
          '-c',
          `core.hooksPath=${join(dir, 'no-hooks')}`,
          ...args,
        ],
        { cwd: dir, env, encoding: 'utf8' },
      ).trim()
    git('init', '--quiet', '-b', 'main')
    mkdirSync(join(dir, 'tools'))
    copyFileSync(join(REPO, TOOL), join(dir, TOOL))
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'app', version: '0.1.0' }))
    git('add', '.')
    git('commit', '--quiet', '--no-verify', '-m', 'first')
    const first = git('rev-parse', 'HEAD')
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'app', version }))
    git('commit', '--quiet', '--no-verify', '-am', version)
    const tagged = git('rev-parse', 'HEAD')
    for (const ref of ['origin/development', 'origin/main']) {
      git('update-ref', `refs/remotes/${ref}`, mainline.includes(ref) ? tagged : first)
    }
    git('update-ref', 'refs/remotes/origin/side', tagged)
    git('checkout', '--quiet', '--detach', tagged)
    return dir
  }

  const check = (dir: string, tag: string | undefined) => {
    const result = spawnSync(process.execPath, [TOOL], {
      cwd: dir,
      env: tag === undefined ? env : { ...env, RELEASE_TAG: tag },
      encoding: 'utf8',
    })
    return { status: result.status, out: `${result.stdout}${result.stderr}` }
  }

  it('accepts a tag on development that names the package version', () => {
    const { status, out } = check(clone('0.8.0-beta.1', ['origin/development']), 'v0.8.0-beta.1')

    expect(status).toBe(0)
    expect(out).toContain("v0.8.0-beta.1 names package.json's version on origin/development")
  })

  it('accepts a tag on main', () => {
    const { status, out } = check(clone('0.8.0', ['origin/main']), 'v0.8.0')

    expect(status).toBe(0)
    expect(out).toContain('on origin/main')
  })

  it('refuses a tag on a commit neither development nor main holds', () => {
    const { status, out } = check(clone('0.8.0-beta.1', []), 'v0.8.0-beta.1')

    expect(status).toBe(1)
    expect(out).toContain(
      'v0.8.0-beta.1 tags a commit on neither origin/development nor origin/main',
    )
  })

  it('refuses a clone that has neither mainline branch', () => {
    const dir = clone('0.8.0-beta.1', ['origin/development'])
    for (const ref of ['origin/development', 'origin/main']) {
      execFileSync('git', ['update-ref', '-d', `refs/remotes/${ref}`], { cwd: dir, env })
    }

    const { status, out } = check(dir, 'v0.8.0-beta.1')

    expect(status).toBe(1)
    expect(out).toContain('neither origin/development nor origin/main is in this clone')
  })

  it('refuses a tag that names another version', () => {
    const { status, out } = check(clone('0.8.0-alpha.8', ['origin/development']), 'v0.8.0-beta.1')

    expect(status).toBe(1)
    expect(out).toContain("v0.8.0-beta.1 does not name package.json's version 0.8.0-alpha.8")
  })

  it('refuses a run with no tag to check', () => {
    const { status, out } = check(clone('0.8.0-beta.1', ['origin/development']), undefined)

    expect(status).toBe(1)
    expect(out).toContain('RELEASE_TAG names no tag to check')
  })
})
