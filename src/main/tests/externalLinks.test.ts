import { readdirSync, readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, it, jest, beforeEach } from '@jest/globals'

jest.mock('electron', () => ({
  shell: { openExternal: jest.fn(() => Promise.resolve()) },
}))

import { shell } from 'electron'
import {
  setLogSink,
  setMinLogLevel,
  resetLogConfiguration,
  type LogEntry,
} from '../../shared/logger'
import { EXTERNAL_LINK_HOSTS, openExternalLink, parseExternalLink } from '../externalLinks'

const SRC = join(__dirname, '../..')
const SOURCE_ROOTS = ['renderer/src', 'main']

/** Every http(s) URL literal in the renderer and main sources, tests aside, by file. */
function sourceUrlLiterals(): Array<[string, string]> {
  const urls: Array<[string, string]> = []
  for (const root of SOURCE_ROOTS) {
    for (const entry of readdirSync(join(SRC, root), { recursive: true, encoding: 'utf8' })) {
      if (!/\.tsx?$/.test(entry) || /\.test\.tsx?$|(^|[\\/])tests[\\/]/.test(entry)) continue
      const text = readFileSync(join(SRC, root, entry), 'utf8')
      for (const match of text.matchAll(/https?:\/\/[^\s"'`)<>]+/g)) {
        urls.push([join(root, entry), match[0]])
      }
    }
  }
  return urls
}

/** The log entries written while `run` runs. */
async function logged(run: () => Promise<unknown>): Promise<LogEntry[]> {
  const entries: LogEntry[] = []
  setMinLogLevel('debug')
  setLogSink((entry) => entries.push(entry))
  try {
    await run()
  } finally {
    resetLogConfiguration()
  }
  return entries
}

describe('openExternalLink', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it.each(EXTERNAL_LINK_HOSTS)('opens an https link on %s', async (host) => {
    expect(await openExternalLink(`https://${host}/page`)).toBe(true)
    expect(shell.openExternal).toHaveBeenCalledWith(`https://${host}/page`)
  })

  it.each([
    'https://example.com/docs',
    'http://photonics.rocks/docs/',
    'https://photonics.rocks.example.com/',
    'https://docs.photonics.rocks/',
    'https://user:secret@photonics.rocks/',
    'https://photonics.rocks:8443/',
    'file:///etc/passwd',
    'smb://host/share',
    'javascript:alert(1)',
    'not a url',
  ])('refuses %s without reaching the system handler', async (url) => {
    const entries = await logged(async () => {
      expect(await openExternalLink(url)).toBe(false)
    })

    expect(shell.openExternal).not.toHaveBeenCalled()
    expect(entries.map((entry) => entry.level)).toEqual(['warn'])
  })

  it('logs a refusal from the system handler', async () => {
    jest
      .mocked(shell.openExternal)
      .mockReturnValueOnce(Promise.reject(new Error('no handler')) as Promise<void>)

    const entries = await logged(() => openExternalLink('https://photonics.rocks/docs/'))

    expect(entries.find((entry) => entry.level === 'error')?.data[0]).toEqual(
      new Error('no handler'),
    )
  })
})

describe('the URLs the app carries', () => {
  it('name only hosts the system browser is allowed to open', () => {
    const urls = sourceUrlLiterals()

    expect(urls.map(([, url]) => url)).toContain(
      'https://github.com/NullCarrierNC/photonics-dmx/issues/new',
    )
    expect(urls.filter(([, url]) => parseExternalLink(url) === null)).toEqual([])
  })
})
