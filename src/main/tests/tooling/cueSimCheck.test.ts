import { afterEach, beforeEach, describe, expect, it } from '@jest/globals'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { gitFreeEnv } from '../helpers/gitFreeEnv'
import { trackOrigin } from '../helpers/trackOrigin'

const REPO = join(__dirname, '../../../..')
const TOOLS = [
  'cue-sim-check.mjs',
  'cueSimCore.cjs',
  'cueVersionManifestCore.cjs',
  'cueSimWatchdog.cjs',
  'cue-sim-worker.cjs',
  'coverageThresholdCore.cjs',
  'verifyQuickCore.cjs',
]
const LIBRARY = 'resources/defaults/node-data/cues/yarg/yarg-test.json'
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

/** Commits a library with this cueVersion and group name, and returns the commit. */
function commitLibrary(cueVersion: number, name: string, path = LIBRARY): string {
  const library = { cueVersion, group: { id: 'yarg-test', name }, cues: [] }
  writeFileSync(join(repo, path), `${JSON.stringify(library, null, 2)}\n`)
  git('add', path)
  git('commit', '--quiet', '--no-verify', '-m', `${name} ${cueVersion}`)
  return git('rev-parse', 'HEAD')
}

/** Writes a library with this cueVersion and group name to the working tree. */
function writeLibrary(cueVersion: number, name: string, path = LIBRARY): void {
  const library = { cueVersion, group: { id: 'yarg-test', name }, cues: [] }
  writeFileSync(join(repo, path), `${JSON.stringify(library, null, 2)}\n`)
}

/** Stages a library with this cueVersion and group name, without committing it. */
function stageLibrary(cueVersion: number, name: string, path = LIBRARY): void {
  writeLibrary(cueVersion, name, path)
  git('add', path)
}

/**
 * Runs the check in the scratch repository. `--write` ends the run once the cueVersion guard has
 * passed, since the scratch repository bundles no cues to simulate.
 */
function check(options: { args?: string[]; stdin?: string; baseRef?: string } = {}) {
  const result = spawnSync(
    process.execPath,
    ['tools/cue-sim-check.mjs', '--write', ...(options.args ?? [])],
    {
      cwd: repo,
      input: options.stdin ?? '',
      encoding: 'utf8',
      env: {
        ...env,
        NODE_PATH: join(REPO, 'node_modules'),
        CUE_VERSION_BASE_REF: options.baseRef ?? '',
      },
    },
  )
  return { status: result.status, stdout: result.stdout, stderr: result.stderr }
}

const LIST = 'metrics/cue-sim-fingerprints.txt'

/** Commits the fingerprint list with these lines, and returns the commit. */
function commitList(lines: string[], message: string): string {
  writeFileSync(join(repo, LIST), `${lines.join('\n')}\n`)
  git('add', LIST)
  git('commit', '--quiet', '--no-verify', '-m', message)
  return git('rev-parse', 'HEAD')
}

/**
 * Merges `feature` into development with the fingerprint list as `resolved`, committing the merge
 * whether git merged the list itself or left it in conflict. Returns the merge.
 */
function mergeFeature(resolved?: string[]): string {
  try {
    git('merge', '--quiet', '--no-ff', '--no-edit', 'feature')
  } catch {
    // A conflict in the list, which the resolution below settles.
  }
  if (resolved) {
    writeFileSync(join(repo, LIST), `${resolved.join('\n')}\n`)
    git('add', LIST)
    git('commit', '--quiet', '--no-verify', '--no-edit')
  }
  return git('rev-parse', 'HEAD')
}

const pushLine = (ref: string, local: string, remote: string): string =>
  `refs/heads/${ref} ${local} refs/heads/${ref} ${remote}\n`

/** The pre-push line for a new tag, named by what `git rev-parse <tag>` gives. */
const tagLine = (tag: string): string =>
  `refs/tags/${tag} ${git('rev-parse', tag)} refs/tags/${tag} ${ZERO}\n`

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'cue-sim-check-'))
  for (const file of TOOLS) {
    mkdirSync(join(repo, 'tools'), { recursive: true })
    copyFileSync(join(REPO, 'tools', file), join(repo, 'tools', file))
  }
  for (const domain of ['yarg', 'rb3', 'audio']) {
    mkdirSync(join(repo, 'resources/defaults/node-data/cues', domain), { recursive: true })
  }
  mkdirSync(join(repo, 'metrics'))
  mkdirSync(dirname(join(repo, LIBRARY)), { recursive: true })
  git('init', '--quiet', '-b', 'development')
})

afterEach(() => {
  rmSync(repo, { recursive: true, force: true })
})

describe('cueVersion guard on development', () => {
  it('refuses a pushed commit that edits a bundled file without a cueVersion bump', () => {
    const remote = commitLibrary(3, 'Red')
    const local = commitLibrary(3, 'Blue')

    const result = check({ args: ['--pushed'], stdin: pushLine('development', local, remote) })

    expect(result.status).toBe(1)
    expect(result.stderr).toContain(`${LIBRARY}: content changed but cueVersion is 3`)
  })

  it('accepts a pushed commit that raises the cueVersion', () => {
    const remote = commitLibrary(3, 'Red')
    const local = commitLibrary(4, 'Blue')

    const result = check({ args: ['--pushed'], stdin: pushLine('development', local, remote) })

    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
  })

  it('refuses the edit in CI, held to the commit the push starts from', () => {
    const before = commitLibrary(3, 'Red')
    commitLibrary(3, 'Blue')

    const result = check({ baseRef: before })

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('against where HEAD meets CUE_VERSION_BASE_REF')
  })

  it('holds a new branch to where it meets development', () => {
    commitLibrary(3, 'Red')
    git('checkout', '--quiet', '-b', 'feature')
    const local = commitLibrary(3, 'Blue')

    const result = check({ args: ['--pushed'], stdin: pushLine('feature', local, ZERO) })

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('against where it meets development')
  })

  it('holds development to the release before HEAD when CI names no commit', () => {
    commitLibrary(3, 'Red')
    git('tag', 'v0.1.0')
    commitLibrary(3, 'Blue')

    const result = check({ baseRef: ZERO })

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('against the release before HEAD (v0.1.0)')
  })

  it('accepts a raised cueVersion against the release before HEAD', () => {
    commitLibrary(3, 'Red')
    git('tag', 'v0.1.0')
    commitLibrary(4, 'Blue')

    const result = check({ baseRef: ZERO })

    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
  })

  it('refuses a pushed tag that edits a bundled file since the release before it', () => {
    commitLibrary(3, 'Red')
    git('tag', 'v0.1.0')
    commitLibrary(3, 'Blue')
    git('tag', '--annotate', '--message', 'Beta', 'v0.2.0')

    const result = check({ args: ['--pushed'], stdin: tagLine('v0.2.0') })

    expect(result.status).toBe(1)
    expect(result.stderr).toContain(
      `refs/tags/v0.2.0: ${LIBRARY}: content changed but cueVersion is 3, not above the base's 3, against the release before it (v0.1.0)`,
    )
  })

  it('accepts a pushed tag whose bundled files rose past the release before it', () => {
    commitLibrary(3, 'Red')
    git('tag', 'v0.1.0')
    commitLibrary(4, 'Blue')
    git('tag', 'v0.2.0')

    const result = check({ args: ['--pushed'], stdin: tagLine('v0.2.0') })

    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('against the release before it (v0.1.0)')
  })

  it('refuses a pushed tag with no release before it', () => {
    commitLibrary(3, 'Red')
    git('tag', 'v0.1.0')

    const result = check({ args: ['--pushed'], stdin: tagLine('v0.1.0') })

    expect(result.status).toBe(1)
    expect(result.stderr).toContain(
      'refs/tags/v0.1.0: found no commit at the release before it to compare bundled files with',
    )
  })

  it('holds a tag off development to the release before it when CI names no commit', () => {
    commitLibrary(3, 'Red')
    git('tag', 'v0.1.0')
    git('branch', 'main')
    commitLibrary(3, 'Blue')
    git('checkout', '--quiet', 'main')
    git('merge', '--quiet', '--no-ff', '--no-edit', 'development')

    const result = check({ baseRef: ZERO })

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('against the release before HEAD (v0.1.0)')
  })

  it('holds development to the release before HEAD when CI names a commit this clone lacks', () => {
    commitLibrary(3, 'Red')
    git('tag', 'v0.1.0')
    commitLibrary(3, 'Blue')

    const result = check({ baseRef: 'f'.repeat(40) })

    expect(result.status).toBe(1)
    expect(result.stdout).toContain(
      'CUE_VERSION_BASE_REF names ffffffff, which this clone does not have',
    )
    expect(result.stderr).toContain('against the release before HEAD (v0.1.0)')
  })

  it('accepts a raised cueVersion when CI names a commit this clone lacks', () => {
    commitLibrary(3, 'Red')
    git('tag', 'v0.1.0')
    commitLibrary(4, 'Blue')

    const result = check({ baseRef: 'f'.repeat(40) })

    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
  })

  it('names the release it held HEAD to on a passing run', () => {
    commitLibrary(3, 'Red')
    git('tag', 'v0.1.0')
    commitLibrary(4, 'Blue')

    const result = check({ baseRef: 'f'.repeat(40) })

    expect(result.status).toBe(0)
    expect(result.stdout).toContain(
      'Cue versions: no bundled file changed without a bump against the last commit, ' +
        'the release before HEAD (v0.1.0)',
    )
  })

  it('holds a branch to where it meets development when CI names no commit', () => {
    commitLibrary(3, 'Red')
    git('checkout', '--quiet', '-b', 'feature')
    commitLibrary(3, 'Blue')

    const result = check({ baseRef: ZERO })

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('against where HEAD meets development')
  })

  it('prints each problem once on a branch when CI names no commit', () => {
    commitLibrary(3, 'Red')
    git('checkout', '--quiet', '-b', 'feature')
    commitLibrary(3, 'Blue')

    const result = check({ baseRef: ZERO })

    expect(result.stderr.match(/content changed but cueVersion is 3/g)).toHaveLength(1)
  })
})

describe('cueVersion guard at the tip of development', () => {
  /** Releases v0.1.0, then commits an edit to its library without a cueVersion bump. */
  const unbumpedTip = (): string => {
    commitLibrary(3, 'Red')
    git('tag', 'v0.1.0')
    return commitLibrary(3, 'Blue')
  }

  it('holds development with no upstream to the release before HEAD', () => {
    unbumpedTip()

    const result = check()

    expect(result.status).toBe(1)
    expect(result.stderr).toContain(
      `the working tree: ${LIBRARY}: content changed but cueVersion is 3, not above the base's 3, against the release before HEAD (v0.1.0)`,
    )
  })

  it('holds a detached tip to origin/development behind it', () => {
    unbumpedTip()
    git('update-ref', 'refs/remotes/origin/development', 'v0.1.0')
    git('checkout', '--quiet', '--detach')

    const result = check()

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('against where HEAD meets origin/development')
  })

  it('holds development right after a push to the release before HEAD', () => {
    trackOrigin(git, repo, unbumpedTip())

    const result = check()

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('against the release before HEAD (v0.1.0)')
  })

  it('holds a release tagged at the tip to the release before it', () => {
    unbumpedTip()
    git('tag', 'v0.2.0')

    const result = check()

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('against the release before HEAD (v0.1.0)')
  })

  it('names the base it held a passing tip to', () => {
    commitLibrary(3, 'Red')
    git('tag', 'v0.1.0')
    commitLibrary(4, 'Blue')

    const result = check()

    expect(result.stderr).toBe('')
    expect(result.stdout).toContain(
      'no bundled file changed without a bump against the last commit, the release before HEAD (v0.1.0)',
    )
  })

  it('holds a trial merge to the development tip it merges into', () => {
    commitLibrary(3, 'Red')
    git('checkout', '--quiet', '-b', 'fix')
    commitLibrary(3, 'Blue')
    git('checkout', '--quiet', '--detach', 'development')
    git('merge', '--quiet', '--no-ff', '--no-edit', 'fix')

    const result = check()

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('against where HEAD meets development')
  })

  it('holds an uncommitted edit to the last commit', () => {
    commitLibrary(3, 'Red')
    git('checkout', '--quiet', '-b', 'feature')
    commitLibrary(4, 'Blue')
    writeLibrary(4, 'Green')

    const result = check()

    expect(result.status).toBe(1)
    expect(result.stderr).toContain(
      `the working tree: ${LIBRARY}: content changed but cueVersion is 4, not above the base's 4, against the last commit`,
    )
  })
})

describe('cueVersion guard on a file the base does not have', () => {
  const ADDED = 'resources/defaults/node-data/cues/yarg/yarg-added.json'

  it('refuses a new file edited without a bump in its second commit', () => {
    commitLibrary(3, 'Red')
    git('checkout', '--quiet', '-b', 'feature')
    const added = commitLibrary(1, 'Red', ADDED)
    const local = commitLibrary(1, 'Blue', ADDED)

    const result = check({ args: ['--pushed'], stdin: pushLine('feature', local, ZERO) })

    expect(result.status).toBe(1)
    expect(result.stderr).toContain(
      `refs/heads/feature: ${ADDED}: content changed but cueVersion is 1, not above the base's 1, against its copy at ${added.slice(0, 8)}`,
    )
  })

  it('refuses a working tree edit to a new file without a bump', () => {
    commitLibrary(3, 'Red')
    git('checkout', '--quiet', '-b', 'feature')
    commitLibrary(1, 'Red', ADDED)
    writeFileSync(
      join(repo, ADDED),
      JSON.stringify({ cueVersion: 1, group: { id: 'yarg-test', name: 'Blue' } }),
    )

    const result = check()

    expect(result.status).toBe(1)
    expect(result.stderr).toContain(`${ADDED}: content changed but cueVersion is 1`)
    expect(result.stderr).toContain('against its copy at HEAD')
  })

  it('accepts a new file whose later edits raise the cueVersion', () => {
    commitLibrary(3, 'Red')
    git('checkout', '--quiet', '-b', 'feature')
    commitLibrary(1, 'Red', ADDED)
    commitLibrary(2, 'Blue', ADDED)
    const local = commitLibrary(3, 'Green', ADDED)

    const result = check({ args: ['--pushed'], stdin: pushLine('feature', local, ZERO) })

    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
  })

  it('refuses a re-added file changed without a bump, held to its copy before it was removed', () => {
    commitLibrary(3, 'Red')
    const shipped = commitLibrary(1, 'Red', ADDED)
    git('rm', '--quiet', ADDED)
    git('commit', '--quiet', '--no-verify', '-m', 'remove')
    const remote = git('rev-parse', 'HEAD')
    const local = commitLibrary(1, 'Blue', ADDED)

    const result = check({ args: ['--pushed'], stdin: pushLine('development', local, remote) })

    expect(result.status).toBe(1)
    expect(result.stderr).toContain(
      `${ADDED}: content changed but cueVersion is 1, not above the base's 1, against its copy at ${shipped.slice(0, 8)}`,
    )
  })

  it('accepts a re-added file whose cueVersion rose past its copy before it was removed', () => {
    commitLibrary(3, 'Red')
    commitLibrary(1, 'Red', ADDED)
    git('rm', '--quiet', ADDED)
    git('commit', '--quiet', '--no-verify', '-m', 'remove')
    const remote = git('rev-parse', 'HEAD')
    const local = commitLibrary(2, 'Blue', ADDED)

    const result = check({ args: ['--pushed'], stdin: pushLine('development', local, remote) })

    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
  })

  it('accepts a new file added in one commit', () => {
    commitLibrary(3, 'Red')
    git('checkout', '--quiet', '-b', 'feature')
    const local = commitLibrary(1, 'Red', ADDED)

    const result = check({ args: ['--pushed'], stdin: pushLine('feature', local, ZERO) })

    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
  })
})

describe('cueVersion guard on staged changes', () => {
  const ADDED = 'resources/defaults/node-data/cues/yarg/yarg-added.json'

  it('refuses a staged edit without a cueVersion bump', () => {
    commitLibrary(3, 'Red')
    stageLibrary(3, 'Blue')

    const result = check({ args: ['--staged'] })

    expect(result.status).toBe(1)
    expect(result.stderr).toContain(
      `the staged changes: ${LIBRARY}: content changed but cueVersion is 3`,
    )
  })

  it('accepts a staged edit that raises the cueVersion and simulates nothing', () => {
    commitLibrary(3, 'Red')
    stageLibrary(4, 'Blue')

    const result = check({ args: ['--staged'] })

    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('Cue versions: no bundled file changed without a bump')
    expect(result.stdout).not.toContain(LIST)
  })

  it('reads the index and leaves an unstaged edit alone', () => {
    commitLibrary(3, 'Red')
    stageLibrary(4, 'Blue')
    writeFileSync(join(repo, LIBRARY), JSON.stringify({ cueVersion: 3, group: { name: 'Green' } }))

    const result = check({ args: ['--staged'] })

    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
  })

  it('holds a second staged edit to the cueVersion the last commit raised', () => {
    commitLibrary(5, 'Red')
    git('checkout', '--quiet', '-b', 'feature')
    commitLibrary(6, 'Blue')
    stageLibrary(6, 'Green')

    const result = check({ args: ['--staged'] })

    expect(result.status).toBe(1)
    expect(result.stderr).toContain(
      `the staged changes: ${LIBRARY}: content changed but cueVersion is 6, not above the base's 6, against the last commit`,
    )
  })

  it('holds a staged edit to a file development lacks to its copy at HEAD', () => {
    commitLibrary(3, 'Red')
    git('checkout', '--quiet', '-b', 'feature')
    commitLibrary(1, 'Red', ADDED)
    stageLibrary(1, 'Blue', ADDED)

    const result = check({ args: ['--staged'] })

    expect(result.status).toBe(1)
    expect(result.stderr).toContain(
      `the staged changes: ${ADDED}: content changed but cueVersion is 1, not above the base's 1, against the last commit`,
    )
  })

  it('runs from the pre-commit hook and refuses the commit', () => {
    const hook = readFileSync(join(REPO, '.husky/pre-commit'), 'utf8')
    const lines = hook.split('\n').filter((line) => line.includes('cue-sim:check'))
    expect(lines).toHaveLength(1)
    writeFileSync(
      join(repo, 'package.json'),
      JSON.stringify({
        private: true,
        scripts: { 'cue-sim:check': 'node tools/cue-sim-check.mjs' },
      }),
    )
    commitLibrary(3, 'Red')
    git('checkout', '--quiet', '-b', 'feature')
    commitLibrary(1, 'Red', ADDED)
    stageLibrary(1, 'Blue', ADDED)

    const result = spawnSync('sh', ['-e', '-c', lines[0]], {
      cwd: repo,
      encoding: 'utf8',
      env: { ...env, NODE_PATH: join(REPO, 'node_modules') },
    })

    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain(`the staged changes: ${ADDED}: content changed`)
  })
})

describe('cueVersion guard without a base', () => {
  it('refuses a push whose remote commit this clone does not have', () => {
    const local = commitLibrary(3, 'Red')

    const result = check({
      args: ['--pushed'],
      stdin: pushLine('development', local, 'f'.repeat(40)),
    })

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('which this clone does not have')
  })

  it('refuses development with no release before HEAD when CI names no commit', () => {
    commitLibrary(3, 'Red')

    const result = check({ baseRef: ZERO })

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('found no commit at the release before HEAD')
  })

  it('refuses a working tree with no branch base to compare with', () => {
    commitLibrary(3, 'Red')
    git('checkout', '--quiet', '--orphan', 'unrelated')
    git('commit', '--quiet', '--no-verify', '-m', 'unrelated')
    git('branch', '--quiet', '-D', 'development')

    const result = check()

    expect(result.status).toBe(1)
    expect(result.stderr).toContain(
      'the working tree: found no commit at the release before HEAD to compare bundled files with',
    )
  })
})

describe('cueVersion guard on a push feed', () => {
  it.each([
    ['an empty feed', ''],
    ['a feed of other text', 'not a push\n'],
  ])('refuses a push from %s', (_, stdin) => {
    commitLibrary(3, 'Red')

    const result = check({ args: ['--pushed'], stdin })

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('the push on stdin holds no')
  })

  it('accepts a push that only deletes a remote branch', () => {
    const remote = commitLibrary(3, 'Red')

    const result = check({
      args: ['--pushed'],
      stdin: `(delete) ${ZERO} refs/heads/gone ${remote}\n`,
    })

    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
  })
})

describe('fingerprints recorded in merges', () => {
  let remote: string

  beforeEach(() => {
    remote = commitList(['a 1', 'b 1', 'c 1'], 'List')
    git('checkout', '--quiet', '-b', 'feature')
  })

  it('refuses a pushed merge that records fingerprints neither side recorded', () => {
    commitList(['a 2', 'b 1', 'c 1'], 'Feature moves a')
    git('checkout', '--quiet', 'development')
    commitList(['a 3', 'b 1', 'c 1'], 'Development moves a')
    const merge = mergeFeature(['a 4', 'b 1', 'c 1'])

    const result = check({ args: ['--pushed'], stdin: pushLine('development', merge, remote) })

    expect(result.status).toBe(1)
    expect(result.stderr).toContain(
      `refs/heads/development: merge ${merge.slice(0, 8)} records cue fingerprints neither parent holds`,
    )
  })

  it('refuses the same merge in CI', () => {
    commitList(['a 2', 'b 1', 'c 1'], 'Feature moves a')
    git('checkout', '--quiet', 'development')
    commitList(['a 3', 'b 1', 'c 1'], 'Development moves a')
    const merge = mergeFeature(['a 4', 'b 1', 'c 1'])

    const result = check({ baseRef: remote })

    expect(result.status).toBe(1)
    expect(result.stderr).toContain(`merge ${merge.slice(0, 8)} records cue fingerprints`)
  })

  it('refuses a pushed tag over such a merge since the release before it', () => {
    git('tag', 'v0.1.0', remote)
    commitList(['a 2', 'b 1', 'c 1'], 'Feature moves a')
    git('checkout', '--quiet', 'development')
    commitList(['a 3', 'b 1', 'c 1'], 'Development moves a')
    const merge = mergeFeature(['a 4', 'b 1', 'c 1'])
    git('tag', 'v0.2.0')

    const result = check({ args: ['--pushed'], stdin: tagLine('v0.2.0') })

    expect(result.status).toBe(1)
    expect(result.stderr).toContain(
      `refs/tags/v0.2.0: merge ${merge.slice(0, 8)} records cue fingerprints neither parent holds`,
    )
  })

  it('accepts a merge git made of each side recording its own fingerprints', () => {
    commitList(['a 2', 'b 1', 'c 1'], 'Feature moves a')
    git('checkout', '--quiet', 'development')
    commitList(['a 1', 'b 1', 'c 3'], 'Development moves c')
    const merge = mergeFeature()

    const result = check({ args: ['--pushed'], stdin: pushLine('development', merge, remote) })

    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
  })

  it('accepts a merge that keeps a parent list in another order and spacing', () => {
    commitList(['settings', 'a 2', 'b 1', 'c 1'], 'Feature moves a')
    git('checkout', '--quiet', 'development')
    commitList(['settings', 'a 3', 'b 1', 'c 1'], 'Development moves a')
    const merge = mergeFeature(['settings', 'c 1', 'b 1 ', '', 'a 3'])

    const result = check({ args: ['--pushed'], stdin: pushLine('development', merge, remote) })

    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
  })

  it('accepts a conflicted merge that keeps a parent list, re-recorded after it', () => {
    commitList(['a 2', 'b 1', 'c 1'], 'Feature moves a')
    git('checkout', '--quiet', 'development')
    commitList(['a 3', 'b 1', 'c 1'], 'Development moves a')
    mergeFeature(['a 3', 'b 1', 'c 1'])
    const after = commitList(['a 4', 'b 1', 'c 1'], 'Re-record a after the merge')

    const result = check({ args: ['--pushed'], stdin: pushLine('development', after, remote) })

    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
  })
})

describe('cue simulation on a push', () => {
  /** Runs the pushed check without `--write`, as the pre-push hook does. */
  const pushed = (stdin: string) =>
    spawnSync(process.execPath, ['tools/cue-sim-check.mjs', '--pushed'], {
      cwd: repo,
      input: stdin,
      encoding: 'utf8',
      env: { ...env, NODE_PATH: join(REPO, 'node_modules'), CUE_VERSION_BASE_REF: '' },
    })
  const SKIPPED = 'no pushed commit changes a cue file or the source the simulation runs'

  it('skips the simulation when no pushed commit changes a bundled file', () => {
    const remote = commitLibrary(3, 'Red')
    writeFileSync(join(repo, 'notes.txt'), 'not a cue\n')
    git('add', 'notes.txt')
    git('commit', '--quiet', '--no-verify', '-m', 'notes')
    const local = git('rev-parse', 'HEAD')

    const result = pushed(pushLine('development', local, remote))

    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    expect(result.stdout).toContain(SKIPPED)
  })

  it('simulates when a pushed commit changes a bundled file', () => {
    const remote = commitLibrary(3, 'Red')
    const local = commitLibrary(4, 'Blue')

    const result = pushed(pushLine('development', local, remote))

    expect(result.stdout).not.toContain(SKIPPED)
    expect(result.stderr).toContain(`Missing ${LIST}`)
  })

  it('simulates when a pushed commit changes source the simulator imports', () => {
    const sim = join(repo, 'src/photonics-dmx/sim')
    mkdirSync(sim, { recursive: true })
    writeFileSync(join(sim, 'CueSimulator.ts'), "import { step } from './step'\nexport { step }\n")
    writeFileSync(join(sim, 'step.ts'), 'export const step = 1\n')
    git('add', 'src')
    const remote = commitLibrary(3, 'Red')
    writeFileSync(join(sim, 'step.ts'), 'export const step = 2\n')
    git('commit', '--quiet', '--no-verify', '-am', 'step')
    const local = git('rev-parse', 'HEAD')

    const result = pushed(pushLine('development', local, remote))

    expect(result.stdout).not.toContain(SKIPPED)
  })

  it('skips the simulation when the pushed source is outside what the simulator imports', () => {
    const sim = join(repo, 'src/photonics-dmx/sim')
    mkdirSync(sim, { recursive: true })
    writeFileSync(join(sim, 'CueSimulator.ts'), 'export const sim = 1\n')
    writeFileSync(join(repo, 'src/unrelated.ts'), 'export const other = 1\n')
    git('add', 'src')
    const remote = commitLibrary(3, 'Red')
    writeFileSync(join(repo, 'src/unrelated.ts'), 'export const other = 2\n')
    git('commit', '--quiet', '--no-verify', '-am', 'other')
    const local = git('rev-parse', 'HEAD')

    const result = pushed(pushLine('development', local, remote))

    expect(result.stderr).toBe('')
    expect(result.stdout).toContain(SKIPPED)
  })

  it('simulates when a pushed commit changes the fingerprint list', () => {
    const remote = commitLibrary(3, 'Red')
    const local = commitList(['# settings'], 'list')

    const result = pushed(pushLine('development', local, remote))

    expect(result.stdout).not.toContain(SKIPPED)
  })
})
