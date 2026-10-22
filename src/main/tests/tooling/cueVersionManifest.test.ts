import { afterEach, describe, expect, it } from '@jest/globals'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { gitFreeEnv } from '../helpers/gitFreeEnv'

/* eslint-disable @typescript-eslint/no-require-imports */
const {
  MANIFEST,
  readBundled,
  entryOf,
  renderManifest,
  parseManifest,
  compareManifest,
  compareRelease,
} = require('../../../../tools/cueVersionManifestCore.cjs')
/* eslint-enable @typescript-eslint/no-require-imports */

type Entry = { path: string; digest: string; cueVersion: number }
type Run = (...args: string[]) => { status: number | null; stderr: string }

/** The environment without git's variables or the one GitHub Actions sets on its runners. */
const localEnv = (): NodeJS.ProcessEnv => {
  const env = gitFreeEnv()
  delete env.GITHUB_ACTIONS
  return env
}

const REPO = join(__dirname, '../../../..')
const PATH = 'resources/defaults/node-data/cues/yarg/yarg-test.json'

const file = (cueVersion: number | undefined, colour: string, path = PATH) => ({
  path,
  text: JSON.stringify({ version: 1, ...(cueVersion === undefined ? {} : { cueVersion }), colour }),
})

const manifestOf = (...entries: Entry[]) => parseManifest(renderManifest(entries))

describe('cueVersion manifest', () => {
  it('records every bundled cue and effect file at its content and cueVersion', () => {
    const recorded = parseManifest(readFileSync(join(REPO, MANIFEST), 'utf8'))

    expect(compareManifest(recorded, readBundled(REPO).map(entryOf))).toEqual({
      refused: [],
      stale: [],
    })
  })

  it('refuses a content change that keeps its cueVersion', () => {
    const recorded = manifestOf(entryOf(file(3, 'red')))

    expect(compareManifest(recorded, [entryOf(file(3, 'blue'))])).toEqual({
      refused: [`${PATH}: content changed but cueVersion is 3, not above the recorded 3`],
      stale: [],
    })
  })

  it('reads a file with no cueVersion as 0', () => {
    const recorded = manifestOf(entryOf(file(undefined, 'red')))

    expect(compareManifest(recorded, [entryOf(file(undefined, 'blue'))]).refused).toEqual([
      `${PATH}: content changed but cueVersion is 0, not above the recorded 0`,
    ])
    expect(compareManifest(recorded, [entryOf(file(1, 'blue'))]).refused).toEqual([])
  })

  it('refuses a cueVersion that falls', () => {
    const recorded = manifestOf(entryOf(file(3, 'red')))

    expect(compareManifest(recorded, [entryOf(file(2, 'red'))]).refused).toEqual([
      `${PATH}: cueVersion fell from 3 to 2`,
    ])
  })

  it('asks for a rewrite once a changed file has a higher cueVersion', () => {
    const recorded = manifestOf(entryOf(file(3, 'red')))

    expect(compareManifest(recorded, [entryOf(file(4, 'blue'))])).toEqual({
      refused: [],
      stale: [`${PATH}: cueVersion rose from 3 to 4`],
    })
  })

  it('asks for a rewrite for a bundled file it does not list, and an entry with no file', () => {
    const other = 'resources/defaults/node-data/effects/yarg/yarg-gone.json'
    const recorded = manifestOf(entryOf(file(1, 'red', other)))

    expect(compareManifest(recorded, [entryOf(file(1, 'red'))]).stale).toEqual([
      `${PATH}: not in ${MANIFEST}`,
      `${other}: in ${MANIFEST} but not bundled`,
    ])
  })

  it('digests content without its cueVersion or its layout', () => {
    const compact = entryOf(file(3, 'red'))
    const spread = entryOf({
      path: PATH,
      text: JSON.stringify({ version: 1, cueVersion: 9, colour: 'red' }, null, 2),
    })

    expect(spread.digest).toBe(compact.digest)
    expect(entryOf(file(3, 'blue')).digest).not.toBe(compact.digest)
  })

  it('turns away a manifest line that is not a path, digest and cueVersion', () => {
    expect(() => parseManifest(`${PATH} 12 3\n`)).toThrow(`${MANIFEST} line 1`)
  })
})

describe('cueVersion against the last release', () => {
  const released = [entryOf(file(3, 'red'))]

  it('refuses content that differs from the release at its released cueVersion or below', () => {
    expect(compareRelease(released, [entryOf(file(3, 'blue'))], 'v1.0.0')).toEqual([
      `${PATH}: content differs from v1.0.0 but cueVersion is 3, not above the released 3`,
    ])
    expect(compareRelease(released, [entryOf(file(2, 'blue'))], 'v1.0.0')).toHaveLength(1)
  })

  it('takes a change with a cueVersion above the release, and a file the release did not ship', () => {
    const added = entryOf(file(1, 'red', 'resources/defaults/node-data/effects/yarg/yarg-new.json'))

    expect(compareRelease(released, [entryOf(file(4, 'blue')), added], 'v1.0.0')).toEqual([])
    expect(compareRelease(released, [entryOf(file(3, 'red'))], 'v1.0.0')).toEqual([])
  })
})

describe('cue-version-manifest command', () => {
  const dirs: string[] = []

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  /** A folder holding the tool and one bundled file. */
  const repository = (): {
    dir: string
    bundle: (text: string) => void
    unbundle: () => void
    run: Run
    runInCi: Run
  } => {
    const dir = mkdtempSync(join(tmpdir(), 'cue-version-manifest-'))
    dirs.push(dir)
    mkdirSync(join(dir, 'tools'))
    mkdirSync(join(dir, 'metrics'))
    for (const tool of ['cue-version-manifest.mjs', 'cueVersionManifestCore.cjs']) {
      copyFileSync(join(REPO, 'tools', tool), join(dir, 'tools', tool))
    }
    const bundle = (text: string): void => {
      mkdirSync(dirname(join(dir, PATH)), { recursive: true })
      writeFileSync(join(dir, PATH), text)
    }
    const unbundle = (): void => rmSync(join(dir, PATH))
    const runWith =
      (env: NodeJS.ProcessEnv): Run =>
      (...args) => {
        const result = spawnSync(process.execPath, ['tools/cue-version-manifest.mjs', ...args], {
          cwd: dir,
          encoding: 'utf8',
          env,
        })
        return { status: result.status, stderr: result.stderr }
      }
    const run = runWith(localEnv())
    const runInCi = runWith({ ...localEnv(), GITHUB_ACTIONS: 'true' })
    return { dir, bundle, unbundle, run, runInCi }
  }

  /** Commits everything in `dir`, in a new repository if it has none, and tags it as `tag`. */
  const release = (dir: string, tag: string): void => {
    const gitConfig = join(dir, '.gitconfig-empty')
    writeFileSync(gitConfig, '')
    const env = {
      ...localEnv(),
      GIT_CONFIG_GLOBAL: gitConfig,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Fixture',
      GIT_AUTHOR_EMAIL: 'fixture@example.test',
      GIT_COMMITTER_NAME: 'Fixture',
      GIT_COMMITTER_EMAIL: 'fixture@example.test',
    }
    const git = (...args: string[]): void => {
      execFileSync('git', args, { cwd: dir, env, stdio: 'ignore' })
    }
    if (!existsSync(join(dir, '.git'))) git('init', '-q')
    git('add', '-A')
    git('commit', '-q', '-m', 'release')
    git('tag', tag)
  }

  it('writes the manifest, then fails a content change until its cueVersion rises', () => {
    const { bundle, run } = repository()
    bundle(file(3, 'red').text)

    expect(run('--write').status).toBe(0)
    expect(run().status).toBe(0)

    bundle(file(3, 'blue').text)
    const unbumped = run()
    const refusedWrite = run('--write')
    bundle(file(4, 'blue').text)
    const bumped = run()
    const recorded = run('--write')

    expect(unbumped.status).toBe(1)
    expect(unbumped.stderr).toContain('content changed but cueVersion is 3')
    expect(refusedWrite.status).toBe(1)
    expect(bumped.status).toBe(1)
    expect(bumped.stderr).toContain('cueVersion rose from 3 to 4')
    expect(recorded.status).toBe(0)
    expect(run().status).toBe(0)
  })

  it('refuses to record a file that left and came back changed at its released cueVersion', () => {
    const { dir, bundle, unbundle, run } = repository()
    bundle(file(3, 'red').text)
    expect(run('--write').status).toBe(0)
    release(dir, 'v1.0.0')

    unbundle()
    const dropped = run('--write')
    bundle(file(3, 'blue').text)
    const readded = run('--write')
    const checked = run()
    bundle(file(4, 'blue').text)
    const bumped = run('--write')

    expect(dropped.status).toBe(0)
    expect(readded.status).toBe(1)
    expect(readded.stderr).toContain('content differs from v1.0.0 but cueVersion is 3')
    expect(checked.status).toBe(1)
    expect(checked.stderr).toContain('content differs from v1.0.0')
    expect(bumped.status).toBe(0)
  })

  it('holds a tagged HEAD to the release before its tag', () => {
    const { dir, bundle, run } = repository()
    bundle(file(3, 'red').text)
    expect(run('--write').status).toBe(0)
    release(dir, 'v1.0.0')
    bundle(file(3, 'blue').text)
    writeFileSync(join(dir, MANIFEST), renderManifest([entryOf(file(3, 'blue'))]))
    release(dir, 'v1.1.0')

    const checked = run()

    expect(checked.status).toBe(1)
    expect(checked.stderr).toContain('content differs from v1.0.0 but cueVersion is 3')
  })

  it('fails in CI when no release tag is reachable', () => {
    const { bundle, run, runInCi } = repository()
    bundle(file(3, 'red').text)
    expect(run('--write').status).toBe(0)

    const checked = runInCi()

    expect(checked.status).toBe(1)
    expect(checked.stderr).toContain('No release tag')
  })

  it('holds the files to the manifest alone when no release tag is reachable, and says so', () => {
    const { bundle, run } = repository()
    bundle(file(3, 'red').text)

    const written = run('--write')

    expect(written.status).toBe(0)
    expect(written.stderr).toContain('No release tag')
  })
})
