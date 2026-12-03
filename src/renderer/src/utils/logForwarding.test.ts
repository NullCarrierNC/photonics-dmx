/** @jest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { RENDERER_SEND } from '../../../shared/ipcChannels'
import { createLogger, resetLogConfiguration } from '../../../shared/logger'
import { PAGE_CLIP_HEADROOM, RENDERER_LOG_LIMITS } from '../../../shared/rendererLog'
import { installWindowApi } from '@renderer/tests/helpers/windowApiStub'
import { installLogForwarding } from './logForwarding'

const api = installWindowApi()
const log = createLogger('CueEditor')

/** An error with a short, fixed stack. */
function errorWithStack(message: string): Error {
  const error = new Error(message)
  error.stack = `Error: ${message}\n    at save (CueEditor.tsx:10:5)`
  return error
}

/** What the page sent main on the log channel, oldest first. */
const forwarded = (): unknown[] =>
  api.sendToMain.mock.calls
    .filter(([channel]) => channel === RENDERER_SEND.LOG_ENTRY)
    .map(([, entry]) => entry)

let uninstall: () => void

beforeEach(() => {
  jest.useFakeTimers()
  api.sendToMain.mockReset()
  jest.spyOn(console, 'error').mockImplementation(() => {})
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  jest.spyOn(console, 'info').mockImplementation(() => {})
  uninstall = installLogForwarding()
})

afterEach(() => {
  uninstall()
  resetLogConfiguration()
  jest.restoreAllMocks()
  jest.useRealTimers()
})

describe('renderer log forwarding', () => {
  it('forwards an error once with its scope, text and the error as message and stack', () => {
    const error = errorWithStack('save refused')

    log.error('Save failed:', error)

    expect(forwarded()).toEqual([
      { level: 'error', scope: 'CueEditor', message: 'Save failed:', details: [error.stack] },
    ])
  })

  it('forwards a warning with each data argument as text', () => {
    log.warn('Odd value', { nodeId: 'a' }, 5, undefined)

    expect(forwarded()).toEqual([
      {
        level: 'warn',
        scope: 'CueEditor',
        message: 'Odd value',
        details: ['{"nodeId":"a"}', '5', 'undefined'],
      },
    ])
  })

  it('keeps info and debug in the page', () => {
    log.info('Loaded')
    log.debug('Frame')

    expect(forwarded()).toEqual([])
  })

  it('writes each entry to the console', () => {
    const error = errorWithStack('save refused')

    log.error('Save failed:', error)
    log.info('Loaded')

    expect(console.error).toHaveBeenCalledWith('[CueEditor] Save failed:', error)
    expect(console.info).toHaveBeenCalledWith('[CueEditor] Loaded')
  })

  it('drops entries past the burst and says how many once the window clears', () => {
    const { burst, windowMs } = RENDERER_LOG_LIMITS
    for (let i = 0; i < burst + 5; i++) log.error(`Frame ${i} failed`)

    expect(forwarded()).toHaveLength(burst)

    jest.advanceTimersByTime(windowMs)

    expect(forwarded()).toHaveLength(burst + 1)
    expect(forwarded()[burst]).toEqual({
      level: 'warn',
      scope: 'LogForwarding',
      message: '5 more warnings and errors in the last 60 s were left out of the log file',
      details: [],
    })

    log.error('Next window')

    expect(forwarded()).toHaveLength(burst + 2)
  })

  it('starts a fresh burst once a full window passes', () => {
    const { burst, windowMs } = RENDERER_LOG_LIMITS
    for (let i = 0; i < burst; i++) log.error(`Frame ${i} failed`)

    jest.advanceTimersByTime(windowMs)
    log.error('Next window')

    expect(forwarded()).toHaveLength(burst + 1)
    expect(forwarded()[burst]).toMatchObject({ message: 'Next window' })
  })

  it('keeps forwarding errors once warnings have spent their burst', () => {
    const { burst } = RENDERER_LOG_LIMITS
    for (let i = 0; i < burst + 5; i++) log.warn(`Frame ${i} slow`)

    log.error('Save failed')

    expect(forwarded()).toHaveLength(burst + 1)
    expect(forwarded()[burst]).toMatchObject({ level: 'error', message: 'Save failed' })
  })

  it('sends repeats of an entry as one count once a different entry arrives', () => {
    for (let i = 0; i < 50; i++) log.warn('Layout shifted')

    log.error('Save failed')

    expect(forwarded()).toEqual([
      { level: 'warn', scope: 'CueEditor', message: 'Layout shifted', details: [] },
      {
        level: 'warn',
        scope: 'CueEditor',
        message: 'Repeated 49 more times: Layout shifted',
        details: [],
      },
      { level: 'error', scope: 'CueEditor', message: 'Save failed', details: [] },
    ])
  })

  it('sends the repeat count when the window ends and starts the next window in full', () => {
    const { windowMs } = RENDERER_LOG_LIMITS
    for (let i = 0; i < 10; i++) log.warn('Layout shifted')

    jest.advanceTimersByTime(windowMs)
    for (let i = 0; i < 3; i++) log.warn('Layout shifted')
    jest.advanceTimersByTime(windowMs)

    expect(forwarded()).toEqual([
      { level: 'warn', scope: 'CueEditor', message: 'Layout shifted', details: [] },
      {
        level: 'warn',
        scope: 'CueEditor',
        message: 'Repeated 9 more times: Layout shifted',
        details: [],
      },
      { level: 'warn', scope: 'CueEditor', message: 'Layout shifted', details: [] },
      {
        level: 'warn',
        scope: 'CueEditor',
        message: 'Repeated 2 more times: Layout shifted',
        details: [],
      },
    ])
  })

  it('forwards two different uncaught errors each with its own stack', () => {
    const first = errorWithStack('render loop')
    const second = errorWithStack('invoke refused')

    window.dispatchEvent(new ErrorEvent('error', { error: first, message: first.message }))
    window.dispatchEvent(new ErrorEvent('error', { error: second, message: second.message }))

    expect(forwarded()).toEqual([
      { level: 'error', scope: 'Window', message: 'Uncaught error', details: [first.stack] },
      { level: 'error', scope: 'Window', message: 'Uncaught error', details: [second.stack] },
    ])
  })

  it('counts the same uncaught error thrown three times in one window as two repeats', () => {
    const { windowMs } = RENDERER_LOG_LIMITS
    const thrown = errorWithStack('render loop')

    for (let i = 0; i < 3; i++) {
      window.dispatchEvent(new ErrorEvent('error', { error: thrown, message: thrown.message }))
    }

    expect(forwarded()).toHaveLength(1)

    jest.advanceTimersByTime(windowMs)

    expect(forwarded()).toEqual([
      { level: 'error', scope: 'Window', message: 'Uncaught error', details: [thrown.stack] },
      {
        level: 'error',
        scope: 'Window',
        message: 'Repeated 2 more times: Uncaught error',
        details: [],
      },
    ])
  })

  it('forwards the same uncaught error in full again once its window has ended', () => {
    const { windowMs } = RENDERER_LOG_LIMITS
    const thrown = errorWithStack('render loop')
    const uncaught = { level: 'error', scope: 'Window', message: 'Uncaught error' }

    window.dispatchEvent(new ErrorEvent('error', { error: thrown, message: thrown.message }))
    jest.advanceTimersByTime(windowMs)
    window.dispatchEvent(new ErrorEvent('error', { error: thrown, message: thrown.message }))

    expect(forwarded()).toEqual([
      { ...uncaught, details: [thrown.stack] },
      { ...uncaught, details: [thrown.stack] },
    ])
  })

  it('forwards one message with two different text details as two entries', () => {
    const panel = createLogger('ErrorBoundary')

    panel.error('[Panel] Caught error:', 'TypeError: rig is undefined\n    at Panel')
    panel.error('[Panel] Caught error:', 'RangeError: index out of range\n    at Panel')

    expect(forwarded()).toEqual([
      {
        level: 'error',
        scope: 'ErrorBoundary',
        message: '[Panel] Caught error:',
        details: ['TypeError: rig is undefined\n    at Panel'],
      },
      {
        level: 'error',
        scope: 'ErrorBoundary',
        message: '[Panel] Caught error:',
        details: ['RangeError: index out of range\n    at Panel'],
      },
    ])
  })

  it('counts an entry with no data after the same entry as a repeat', () => {
    log.warn('Layout shifted')
    log.warn('Layout shifted')
    log.error('Save failed')

    expect(forwarded()).toEqual([
      { level: 'warn', scope: 'CueEditor', message: 'Layout shifted', details: [] },
      {
        level: 'warn',
        scope: 'CueEditor',
        message: 'Repeated 1 more times: Layout shifted',
        details: [],
      },
      { level: 'error', scope: 'CueEditor', message: 'Save failed', details: [] },
    ])
  })

  it('forwards the same message at another level or under another scope', () => {
    log.warn('Bad value')
    log.error('Bad value')
    createLogger('Header').error('Bad value')

    expect(forwarded()).toEqual([
      { level: 'warn', scope: 'CueEditor', message: 'Bad value', details: [] },
      { level: 'error', scope: 'CueEditor', message: 'Bad value', details: [] },
      { level: 'error', scope: 'Header', message: 'Bad value', details: [] },
    ])
  })

  it('forwards an uncaught error and an unhandled rejection', () => {
    const thrown = errorWithStack('render loop')
    const rejected = errorWithStack('invoke refused')

    window.dispatchEvent(new ErrorEvent('error', { error: thrown, message: thrown.message }))
    window.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason: rejected }))

    expect(forwarded()).toEqual([
      { level: 'error', scope: 'Window', message: 'Uncaught error', details: [thrown.stack] },
      {
        level: 'error',
        scope: 'Window',
        message: 'Unhandled promise rejection',
        details: [rejected.stack],
      },
    ])
  })

  it('cuts long text and extra data arguments before they cross', () => {
    const { messageChars, detailChars, details } = RENDERER_LOG_LIMITS
    const messageMax = messageChars * PAGE_CLIP_HEADROOM
    const detailMax = detailChars * PAGE_CLIP_HEADROOM

    log.error(
      'm'.repeat(messageMax + 1),
      ...Array.from({ length: details + 1 }, () => 'd'.repeat(detailMax + 1)),
    )

    expect(forwarded()).toEqual([
      {
        level: 'error',
        scope: 'CueEditor',
        message: `${'m'.repeat(messageMax)} [truncated]`,
        details: Array.from({ length: details }, () => `${'d'.repeat(detailMax)} [truncated]`),
      },
    ])
  })

  it("sends text a little past main's limits whole, so main cuts it after the home folder mask", () => {
    const { messageChars, detailChars } = RENDERER_LOG_LIMITS
    const message = 'm'.repeat(messageChars + 50)
    const detail = 'd'.repeat(detailChars + 50)

    log.error(message, detail)

    expect(forwarded()).toEqual([
      { level: 'error', scope: 'CueEditor', message, details: [detail] },
    ])
  })

  it('never throws into the caller or logs again when the bridge fails', () => {
    api.sendToMain.mockImplementation(() => {
      throw new Error('bridge gone')
    })

    expect(() => log.error('Save failed')).not.toThrow()
    expect(api.sendToMain).toHaveBeenCalledTimes(1)
    expect(console.error).toHaveBeenCalledTimes(1)
  })
})
