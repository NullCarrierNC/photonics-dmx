import { session, type WebContents } from 'electron'
import { is } from '@electron-toolkit/utils'
import { isRendererOrigin } from './rendererOrigin'

/** The policy for the built renderer, which the renderer scheme also sends with its pages. */
export const PRODUCTION_RENDERER_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; base-uri 'none'; object-src 'none'; frame-src 'none'; form-action 'none'"

const DEVELOPMENT_RENDERER_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ws:; worker-src 'self' blob:; base-uri 'none'; object-src 'none'; frame-src 'none'; form-action 'none'"

/**
 * Applies a Content-Security-Policy to all responses in the default session.
 * Development allows the Vite React refresh preamble and websocket HMR.
 */
export function installDefaultSessionContentSecurityPolicy(): void {
  const rendererCsp = is.dev ? DEVELOPMENT_RENDERER_CSP : PRODUCTION_RENDERER_CSP

  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const prior = (details.responseHeaders ?? {}) as Record<string, string | string[] | undefined>
    const responseHeaders: Record<string, string | string[]> = Object.fromEntries(
      Object.entries(prior).filter((e): e is [string, string | string[]] => e[1] !== undefined),
    )
    responseHeaders['content-security-policy'] = [rendererCsp]
    callback({ responseHeaders })
  })
}

/**
 * Disallow top-level navigation away from the loaded page (e.g. `window.location` to an external URL).
 */
export function denyWebContentsWillNavigate(webContents: WebContents): void {
  webContents.on('will-navigate', (event) => {
    event.preventDefault()
  })
}

/**
 * Whether the renderer is allowed to hold `permission`.
 *
 * Audio capture drives the audio-reactive cues, so the microphone is asked for in normal use, and
 * the cue editor's Debug Panel copies text with a sanitized clipboard write. Those are the only
 * ones: nothing here reads the clipboard, captures video, reads a location or talks to a HID or
 * serial device through the web APIs, and DMX hardware is reached from the main process instead.
 */
function isGrantablePermission(permission: string, mediaTypes: readonly string[]): boolean {
  if (permission === 'clipboard-sanitized-write') {
    return true
  }
  if (permission !== 'media') {
    return false
  }
  return mediaTypes.length > 0 && mediaTypes.every((type) => type === 'audio')
}

/**
 * Answers permission requests and checks for the default session. Only a Photonics page is granted
 * anything.
 *
 * Electron grants every request when no handler is installed, so this is what stands between a
 * compromised renderer and the camera, the location and the device APIs.
 */
export function installDefaultSessionPermissionHandlers(): void {
  session.defaultSession.setPermissionRequestHandler(
    (_webContents, permission, callback, details) => {
      const mediaTypes = (details as { mediaTypes?: string[] }).mediaTypes ?? []
      callback(
        isRendererOrigin(details.requestingUrl) && isGrantablePermission(permission, mediaTypes),
      )
    },
  )

  session.defaultSession.setPermissionCheckHandler((_webContents, permission, origin, details) => {
    const mediaType = (details as { mediaType?: string }).mediaType
    return (
      isRendererOrigin(origin) &&
      isGrantablePermission(permission, mediaType === undefined ? [] : [mediaType])
    )
  })
}
