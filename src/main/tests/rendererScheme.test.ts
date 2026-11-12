import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

jest.mock('electron', () => ({
  app: { once: jest.fn() },
  protocol: { registerSchemesAsPrivileged: jest.fn(), handle: jest.fn() },
}))

import { protocol } from 'electron'
import {
  rendererFileFor,
  rendererPageUrl,
  rendererResponse,
  serveRendererFromScheme,
} from '../rendererScheme'

let scratch: string
let rendererDir: string

function canMakeLinks(): boolean {
  const probe = mkdtempSync(join(tmpdir(), 'renderer-scheme-link-'))
  try {
    writeFileSync(join(probe, 'target.txt'), '')
    symlinkSync(join(probe, 'target.txt'), join(probe, 'link.txt'))
    return true
  } catch {
    return false
  } finally {
    rmSync(probe, { recursive: true, force: true })
  }
}

// Windows refuses a symbolic link to an account without the right to make one.
const itWithLinks = process.platform === 'win32' && !canMakeLinks() ? it.skip : it

beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), 'renderer-scheme-'))
  rendererDir = join(scratch, 'out', 'renderer')
  mkdirSync(join(rendererDir, 'assets'), { recursive: true })
  writeFileSync(join(rendererDir, 'index.html'), '<!doctype html>')
  writeFileSync(join(rendererDir, 'assets', 'index-abc.js'), 'export {}')
  writeFileSync(join(rendererDir, 'assets', 'index-abc.css'), 'body{}')
  writeFileSync(join(rendererDir, 'assets', 'font.typeface-abc.json'), '{"glyphs":{}}')
  writeFileSync(join(rendererDir, 'assets', 'icon.png'), 'png')
  writeFileSync(join(rendererDir, 'assets', 'data.bin'), 'bin')
  writeFileSync(join(scratch, 'out', 'secret.txt'), 'secret')
})

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true })
})

async function get(url: string): Promise<{ status: number; type: string | null; body: string }> {
  const response = await rendererResponse(url, rendererDir)
  return {
    status: response.status,
    type: response.headers.get('content-type'),
    body: await response.text(),
  }
}

describe('renderer scheme', () => {
  it('builds the entry URL with the page a window shows', () => {
    expect(rendererPageUrl()).toBe('photonics://renderer/index.html')
    expect(rendererPageUrl('dmx console')).toBe(
      'photonics://renderer/index.html?window=dmx%20console',
    )
  })

  it('serves the entry page and the built assets with their content types', async () => {
    expect(await get('photonics://renderer/index.html?window=console')).toEqual({
      status: 200,
      type: 'text/html; charset=utf-8',
      body: '<!doctype html>',
    })
    expect((await get('photonics://renderer/')).status).toBe(200)
    expect((await get('photonics://renderer/assets/index-abc.js')).type).toBe(
      'text/javascript; charset=utf-8',
    )
    expect((await get('photonics://renderer/assets/index-abc.css')).type).toBe(
      'text/css; charset=utf-8',
    )
    expect((await get('photonics://renderer/assets/font.typeface-abc.json')).type).toBe(
      'application/json; charset=utf-8',
    )
    expect((await get('photonics://renderer/assets/icon.png')).type).toBe('image/png')
    expect((await get('photonics://renderer/assets/data.bin')).type).toBe(
      'application/octet-stream',
    )
  })

  it.each(['photonics://renderer/index.html?window=console', 'photonics://renderer/'])(
    'serves %s with the production content security policy',
    async (url) => {
      const policy = (await rendererResponse(url, rendererDir)).headers.get(
        'content-security-policy',
      )

      expect(policy).toMatch(/(^|; )default-src 'self'(;|$)/)
      expect(policy).toMatch(/(^|; )script-src 'self'(;|$)/)
    },
  )

  it('answers 404 for a missing file and a folder', async () => {
    expect((await get('photonics://renderer/assets/missing.js')).status).toBe(404)
    expect((await get('photonics://renderer/assets')).status).toBe(404)
  })

  it.each([
    'photonics://renderer/../secret.txt',
    'photonics://renderer/%2e%2e/secret.txt',
    'photonics://renderer/assets/..%2f..%2fsecret.txt',
    'photonics://renderer/assets/..%5c..%5csecret.txt',
    'photonics://renderer/..\\secret.txt',
    'photonics://other/index.html',
    'file:///etc/hosts',
  ])('keeps %s from reaching anything outside the renderer folder', async (url) => {
    const answer = await get(url)

    expect(answer.status).toBe(404)
    expect(answer.body).not.toContain('secret')
  })

  itWithLinks(
    itWithLinks === it
      ? 'answers 404 for a link inside the folder that points out of it'
      : 'answers 404 for a link out of the folder (skipped: this host refuses symbolic links)',
    async () => {
      symlinkSync(join(scratch, 'out', 'secret.txt'), join(rendererDir, 'assets', 'link.txt'))

      expect((await get('photonics://renderer/assets/link.txt')).status).toBe(404)
    },
  )

  it('maps no URL to a path outside the folder', () => {
    for (const url of [
      'photonics://renderer/../../../../etc/hosts',
      'photonics://renderer/%2e%2e/%2e%2e/%2e%2e/etc/hosts',
      'photonics://renderer/%00.html',
    ]) {
      const file = rendererFileFor(url, rendererDir)
      expect(file === null || file.startsWith(rendererDir)).toBe(true)
    }
  })

  it.each([
    'photonics://renderer/assets%2findex-abc.js',
    'photonics://renderer/assets%2Findex-abc.js',
    'photonics://renderer/assets%5cindex-abc.js',
    'photonics://renderer/..%2f..%2f..%2fetc%2fhosts',
  ])('maps %s, which holds an encoded separator, to no file', (url) => {
    expect(rendererFileFor(url, rendererDir)).toBeNull()
  })

  it.each([
    'photonics://renderer/assets\\index-abc.js',
    'photonics://renderer/index.html%00',
    'photonics://renderer/assets/index-abc.js%00.png',
  ])('maps %s, which holds a literal backslash or NUL, to no file', (url) => {
    expect(rendererFileFor(url, rendererDir)).toBeNull()
  })

  it('maps a URL naming the folder itself to no file', () => {
    expect(rendererFileFor('photonics://renderer//', rendererDir)).toBeNull()
  })

  it('registers the scheme as standard, secure and fetchable with no further privilege', () => {
    serveRendererFromScheme(rendererDir)

    expect(jest.mocked(protocol.registerSchemesAsPrivileged)).toHaveBeenCalledWith([
      {
        scheme: 'photonics',
        privileges: { standard: true, secure: true, supportFetchAPI: true },
      },
    ])
  })
})
