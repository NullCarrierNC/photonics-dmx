import { afterEach, describe, expect, it } from '@jest/globals'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

/* eslint-disable @typescript-eslint/no-require-imports */
const {
  MANIFEST,
  readBundled,
  entryOf,
  renderManifest,
  parseManifest,
  compareManifest,
} = require('../../../../tools/cueVersionManifestCore.cjs')
/* eslint-enable @typescript-eslint/no-require-imports */

type Entry = { path: string; digest: string; cueVersion: number }
type Run = (...args: string[]) => { status: number | null; stderr: string }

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

describe('cue-version-manifest command', () => {
  const dirs: string[] = []

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  /** A repository holding the tool and one bundled file. */
  const repository = (): { dir: string; bundle: (text: string) => void; run: Run } => {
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
    const run: Run = (...args) => {
      const result = spawnSync(process.execPath, ['tools/cue-version-manifest.mjs', ...args], {
        cwd: dir,
        encoding: 'utf8',
      })
      return { status: result.status, stderr: result.stderr }
    }
    return { dir, bundle, run }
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
})
