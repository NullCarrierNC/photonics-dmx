/**
 * Permission answers for the renderer session.
 *
 * Electron grants every request when no handler is installed, so these two handlers are the whole
 * of what the renderer is allowed to reach.
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals'

type RequestHandler = (
  webContents: unknown,
  permission: string,
  callback: (granted: boolean) => void,
  details: Record<string, unknown>,
) => void

type CheckHandler = (
  webContents: unknown,
  permission: string,
  origin: string,
  details: Record<string, unknown>,
) => boolean

type HeadersListener = (
  details: { responseHeaders?: Record<string, string[]> },
  callback: (response: { responseHeaders: Record<string, string | string[]> }) => void,
) => void

const mockApp = { isPackaged: true }
const mockIs = { dev: false }
const setPermissionRequestHandler = jest.fn<(h: RequestHandler) => void>()
const setPermissionCheckHandler = jest.fn<(h: CheckHandler) => void>()
const onHeadersReceived = jest.fn<(listener: HeadersListener) => void>()

jest.mock('electron', () => ({
  app: mockApp,
  session: {
    defaultSession: {
      setPermissionRequestHandler: (h: RequestHandler) => setPermissionRequestHandler(h),
      setPermissionCheckHandler: (h: CheckHandler) => setPermissionCheckHandler(h),
      webRequest: { onHeadersReceived: (l: HeadersListener) => onHeadersReceived(l) },
    },
  },
}))

jest.mock('@electron-toolkit/utils', () => ({ is: mockIs }))

import {
  installDefaultSessionContentSecurityPolicy,
  installDefaultSessionPermissionHandlers,
} from '../rendererSessionSecurity'

const RENDERER_ORIGIN = 'photonics://renderer'

/**
 * Install the handlers and return them in a form a test can call directly, asked from `origin`
 * unless a test names another.
 */
function installed(origin = RENDERER_ORIGIN): {
  request: (permission: string, details?: Record<string, unknown>) => boolean
  check: (permission: string, details?: Record<string, unknown>) => boolean
} {
  installDefaultSessionPermissionHandlers()
  const requestHandler = setPermissionRequestHandler.mock.calls[0][0]
  const checkHandler = setPermissionCheckHandler.mock.calls[0][0]
  return {
    request: (permission, details = {}) => {
      let granted: boolean | undefined
      requestHandler(
        {},
        permission,
        (value) => {
          granted = value
        },
        { requestingUrl: `${origin}/index.html`, ...details },
      )
      return granted === true
    },
    check: (permission, details = {}) => checkHandler({}, permission, origin, details),
  }
}

describe('renderer session permissions', () => {
  beforeEach(() => {
    setPermissionRequestHandler.mockReset()
    setPermissionCheckHandler.mockReset()
  })

  it('grants the microphone, which the audio-reactive cues run on', () => {
    const { request, check } = installed()

    expect(request('media', { mediaTypes: ['audio'] })).toBe(true)
    expect(check('media', { mediaType: 'audio' })).toBe(true)
  })

  it('grants the sanitized clipboard write the Debug Panel copies with', () => {
    const { request, check } = installed()

    expect(request('clipboard-sanitized-write')).toBe(true)
    expect(check('clipboard-sanitized-write')).toBe(true)
  })

  it('refuses the camera even alongside the microphone', () => {
    const { request } = installed()

    expect(request('media', { mediaTypes: ['video'] })).toBe(false)
    expect(request('media', { mediaTypes: ['audio', 'video'] })).toBe(false)
  })

  it('refuses a media request that names no type', () => {
    const { request, check } = installed()

    expect(request('media', {})).toBe(false)
    expect(check('media', {})).toBe(false)
  })

  it.each([
    ['another origin', 'https://example.com'],
    ['another host on the renderer scheme', 'photonics://elsewhere'],
    ['a local file', 'file://'],
    ['the dev server outside development', 'http://localhost:5173'],
  ])('refuses the microphone to a page from %s', (_label, origin) => {
    const { request, check } = installed(origin)

    expect(request('media', { mediaTypes: ['audio'] })).toBe(false)
    expect(check('media', { mediaType: 'audio' })).toBe(false)
    expect(request('clipboard-sanitized-write')).toBe(false)
  })

  it('grants the microphone to the dev server page while developing', () => {
    mockApp.isPackaged = false
    const env = jest.replaceProperty(process, 'env', {
      ...process.env,
      ELECTRON_RENDERER_URL: 'http://localhost:5173',
    })
    try {
      const { request, check } = installed('http://localhost:5173')

      expect(request('media', { mediaTypes: ['audio'] })).toBe(true)
      expect(check('media', { mediaType: 'audio' })).toBe(true)
    } finally {
      mockApp.isPackaged = true
      env.restore()
    }
  })

  it('refuses everything else the renderer could ask for', () => {
    const { request, check } = installed()

    for (const permission of [
      'geolocation',
      'notifications',
      'midiSysex',
      'display-capture',
      'hid',
      'serial',
      'usb',
      'openExternal',
      'clipboard-read',
      'idle-detection',
    ]) {
      expect(request(permission)).toBe(false)
      expect(check(permission)).toBe(false)
    }
  })
})

describe('renderer content security policy', () => {
  /** The response headers the installed listener hands back for a response carrying `prior`. */
  function answered(prior: Record<string, string[]>): Record<string, string | string[]> {
    onHeadersReceived.mockReset()
    installDefaultSessionContentSecurityPolicy()
    const listener = onHeadersReceived.mock.calls[0][0]
    let headers: Record<string, string | string[]> = {}
    listener({ responseHeaders: prior }, (response) => {
      headers = response.responseHeaders
    })
    return headers
  }

  /** Each directive of a policy by name, with its sources. */
  function directives(policy: string): Map<string, string[]> {
    return new Map(
      policy
        .split(';')
        .map((part) => part.trim().split(/\s+/))
        .filter((words) => words[0] !== '')
        .map(([name, ...sources]) => [name, sources]),
    )
  }

  it('sets the production policy on every response', () => {
    const policy = answered({})['content-security-policy']

    expect(policy).toEqual([expect.any(String)])
    const byName = directives((policy as string[])[0])
    expect(byName.get('default-src')).toEqual(["'self'"])
    expect(byName.get('script-src')).toEqual(["'self'"])
    expect(byName.get('connect-src')).toEqual(["'self'"])
    expect(byName.get('worker-src')).toEqual(["'self'", 'blob:'])
  })

  it.each([
    ['production', false],
    ['development', true],
  ])('closes base, object, frame and form targets in the %s policy', (_name, dev) => {
    mockIs.dev = dev
    const policy = answered({})['content-security-policy']
    mockIs.dev = false

    const byName = directives((policy as string[])[0])
    for (const name of ['base-uri', 'object-src', 'frame-src', 'form-action']) {
      expect([name, byName.get(name)]).toEqual([name, ["'none'"]])
    }
  })

  it('keeps the headers a response already carries', () => {
    expect(answered({ 'x-frame-options': ['DENY'] })['x-frame-options']).toEqual(['DENY'])
  })
})
