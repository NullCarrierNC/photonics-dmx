import { afterEach, describe, expect, it } from '@jest/globals'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { writeRendererLogEntry } from '../../ipc/log-handlers'
import { createFileLogSink, logFileHomeMask } from '../../logging/fileLogSink'
import {
  resetLogConfiguration,
  setLogSink,
  setMinLogLevel,
  type LogEntry,
} from '../../../shared/logger'
import { RENDERER_LOG_LIMITS } from '../../../shared/rendererLog'

/** A home folder mask for a user whose home appears nowhere in these entries. */
const maskNoHome = logFileHomeMask('/Users/nobody')

/** Records what reaches main's sink at the packaged floor. */
function captureAtPackagedFloor(): LogEntry[] {
  const entries: LogEntry[] = []
  setMinLogLevel('warn')
  setLogSink((entry) => entries.push(entry))
  return entries
}

afterEach(() => {
  resetLogConfiguration()
})

describe('renderer log entries in main', () => {
  it.each(['warn', 'error'] as const)('writes a page %s under its window and scope', (level) => {
    const entries = captureAtPackagedFloor()

    writeRendererLogEntry(
      'DMX preview',
      {
        level,
        scope: 'DmxPreviewWindow',
        message: 'Frame failed',
        details: ['Error: boom\n    at draw'],
      },
      maskNoHome,
    )

    expect(entries).toEqual([
      {
        level,
        scope: 'Renderer:DMX preview',
        message: '[DmxPreviewWindow] Frame failed',
        data: ['Error: boom\n    at draw'],
      },
    ])
  })

  it('files an entry under the window main names, whatever the payload claims', () => {
    const entries = captureAtPackagedFloor()

    writeRendererLogEntry(
      'cue editor',
      {
        level: 'error',
        scope: 'CueEditor',
        message: 'Save failed',
        details: [],
        window: 'main',
      },
      maskNoHome,
    )

    expect(entries.map((entry) => entry.scope)).toEqual(['Renderer:cue editor'])
  })

  it('files an entry from a page with no open window as unknown', () => {
    const entries = captureAtPackagedFloor()

    writeRendererLogEntry(
      null,
      { level: 'error', scope: 'App', message: 'Gone', details: [] },
      maskNoHome,
    )

    expect(entries.map((entry) => entry.scope)).toEqual(['Renderer:unknown'])
  })

  it('writes a scope and message holding line breaks on one line', () => {
    const entries = captureAtPackagedFloor()

    writeRendererLogEntry(
      'main',
      {
        level: 'error',
        scope: 'Cue\nEditor',
        message: 'Save failed\r\n[main] Forged line\rend',
        details: ['Error: boom\n    at save'],
      },
      maskNoHome,
    )

    expect(entries).toEqual([
      {
        level: 'error',
        scope: 'Renderer:main',
        message: '[Cue Editor] Save failed  [main] Forged line end',
        data: ['Error: boom\n    at save'],
      },
    ])
  })

  it('cuts oversized text and drops data arguments past the limit', () => {
    const { scopeChars, messageChars, detailChars, details } = RENDERER_LOG_LIMITS
    const entries = captureAtPackagedFloor()

    writeRendererLogEntry(
      'main',
      {
        level: 'error',
        scope: 's'.repeat(scopeChars + 1),
        message: 'm'.repeat(messageChars + 1),
        details: Array.from({ length: details + 1 }, () => 'd'.repeat(detailChars + 1)),
      },
      maskNoHome,
    )

    expect(entries).toEqual([
      {
        level: 'error',
        scope: 'Renderer:main',
        message: `[${'s'.repeat(scopeChars)} [truncated]] ${'m'.repeat(messageChars)} [truncated]`,
        data: Array.from({ length: details }, () => `${'d'.repeat(detailChars)} [truncated]`),
      },
    ])
  })

  it.each([
    ['nothing', undefined],
    ['a string', 'boom'],
    ['an array', ['error', 'App', 'boom']],
    ['an info entry', { level: 'info', scope: 'App', message: 'm', details: [] }],
    ['a debug entry', { level: 'debug', scope: 'App', message: 'm', details: [] }],
    ['an entry with no scope', { level: 'error', message: 'm', details: [] }],
    [
      'an entry whose message is not text',
      { level: 'error', scope: 'App', message: 5, details: [] },
    ],
    ['an entry with no details', { level: 'error', scope: 'App', message: 'm' }],
    [
      'an entry with structured details',
      { level: 'error', scope: 'App', message: 'm', details: [{ stack: 'x' }] },
    ],
  ])('refuses %s without throwing or writing', (_what, payload) => {
    const entries = captureAtPackagedFloor()

    expect(() => writeRendererLogEntry('main', payload, maskNoHome)).not.toThrow()
    expect(entries).toEqual([])
  })
})

describe('renderer log entries in the log file', () => {
  /** The day's log file text after `payload` is written for a user whose home is `homeDir`. */
  async function logFileText(homeDir: string, payload: unknown): Promise<string> {
    const logsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'photonics-renderer-log-'))
    try {
      const { sink, close } = createFileLogSink({ logsDir, homeDir })
      setMinLogLevel('warn')
      setLogSink(sink)
      writeRendererLogEntry('main', payload, logFileHomeMask(homeDir))
      await close()
      const [logFile] = fs.readdirSync(logsDir)
      return fs.readFileSync(path.join(logsDir, logFile), 'utf-8')
    } finally {
      fs.rmSync(logsDir, { recursive: true, force: true })
    }
  }

  /**
   * `limit` characters of text that end part way into the user name of `homeDir`, followed by the
   * rest of a path under it.
   */
  function textCutInsideHome(homeDir: string, sep: string, limit: number): string {
    const lead = 'Could not read '
    const cutAt = homeDir.length - 4
    const filler = 'x'.repeat(limit - lead.length - cutAt)
    return `${filler}${lead}${homeDir}${sep}Documents${sep}cues.json`
  }

  const homes = [
    ['a POSIX', '/Users/testuser', '/'],
    ['a Windows', 'C:\\Users\\testuser', '\\'],
  ] as const

  it.each(homes)(
    'writes no part of the user name when a message cut lands inside %s home folder',
    async (_kind, homeDir, sep) => {
      const message = textCutInsideHome(homeDir, sep, RENDERER_LOG_LIMITS.messageChars)

      const text = await logFileText(homeDir, {
        level: 'error',
        scope: 'App',
        message,
        details: [],
      })

      expect(text).toContain('[truncated]')
      expect(text).toContain('Could not read ~')
      expect(text).not.toMatch(/Users[\\/]+t/)
    },
  )

  it.each(homes)(
    'writes no part of the user name when a detail cut lands inside %s home folder',
    async (_kind, homeDir, sep) => {
      const detail = textCutInsideHome(homeDir, sep, RENDERER_LOG_LIMITS.detailChars)

      const text = await logFileText(homeDir, {
        level: 'error',
        scope: 'App',
        message: 'Save failed',
        details: [detail],
      })

      expect(text).toContain('[truncated]')
      expect(text).toContain('Could not read ~')
      expect(text).not.toMatch(/Users[\\/]+t/)
    },
  )
})
