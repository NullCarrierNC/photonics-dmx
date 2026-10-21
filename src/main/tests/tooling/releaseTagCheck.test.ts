import { afterEach, describe, expect, it } from '@jest/globals'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const REPO = join(__dirname, '../../../..')
const TOOL = 'tools/release-tag-check.mjs'

describe('release-tag-check', () => {
  const dirs: string[] = []

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  const check = (version: string, tag: string | undefined) => {
    const dir = mkdtempSync(join(tmpdir(), 'release-tag-'))
    dirs.push(dir)
    mkdirSync(join(dir, 'tools'))
    copyFileSync(join(REPO, TOOL), join(dir, TOOL))
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'app', version }))
    const env = { ...process.env }
    delete env.RELEASE_TAG
    const result = spawnSync(process.execPath, [TOOL], {
      cwd: dir,
      env: tag === undefined ? env : { ...env, RELEASE_TAG: tag },
      encoding: 'utf8',
    })
    return { status: result.status, out: `${result.stdout}${result.stderr}` }
  }

  it('accepts a tag that names the package version', () => {
    const { status, out } = check('0.8.0-beta.1', 'v0.8.0-beta.1')

    expect(status).toBe(0)
    expect(out).toContain("v0.8.0-beta.1 names package.json's version")
  })

  it('refuses a tag that names another version', () => {
    const { status, out } = check('0.8.0-alpha.8', 'v0.8.0-beta.1')

    expect(status).toBe(1)
    expect(out).toContain("v0.8.0-beta.1 does not name package.json's version 0.8.0-alpha.8")
  })

  it('refuses a run with no tag to check', () => {
    const { status, out } = check('0.8.0-beta.1', undefined)

    expect(status).toBe(1)
    expect(out).toContain('RELEASE_TAG names no tag to check')
  })
})
