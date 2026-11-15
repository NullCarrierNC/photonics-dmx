import { afterEach, describe, expect, it } from '@jest/globals'
import { writeRendererLogEntry } from '../../ipc/log-handlers'
import {
  resetLogConfiguration,
  setLogSink,
  setMinLogLevel,
  type LogEntry,
} from '../../../shared/logger'
import { RENDERER_LOG_LIMITS } from '../../../shared/rendererLog'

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

    writeRendererLogEntry('DMX preview', {
      level,
      scope: 'DmxPreviewWindow',
      message: 'Frame failed',
      details: ['Error: boom\n    at draw'],
    })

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

    writeRendererLogEntry('cue editor', {
      level: 'error',
      scope: 'CueEditor',
      message: 'Save failed',
      details: [],
      window: 'main',
    })

    expect(entries.map((entry) => entry.scope)).toEqual(['Renderer:cue editor'])
  })

  it('files an entry from a page with no open window as unknown', () => {
    const entries = captureAtPackagedFloor()

    writeRendererLogEntry(null, { level: 'error', scope: 'App', message: 'Gone', details: [] })

    expect(entries.map((entry) => entry.scope)).toEqual(['Renderer:unknown'])
  })

  it('writes a scope and message holding line breaks on one line', () => {
    const entries = captureAtPackagedFloor()

    writeRendererLogEntry('main', {
      level: 'error',
      scope: 'Cue\nEditor',
      message: 'Save failed\r\n[main] Forged line\rend',
      details: ['Error: boom\n    at save'],
    })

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

    writeRendererLogEntry('main', {
      level: 'error',
      scope: 's'.repeat(scopeChars + 1),
      message: 'm'.repeat(messageChars + 1),
      details: Array.from({ length: details + 1 }, () => 'd'.repeat(detailChars + 1)),
    })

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

    expect(() => writeRendererLogEntry('main', payload)).not.toThrow()
    expect(entries).toEqual([])
  })
})
