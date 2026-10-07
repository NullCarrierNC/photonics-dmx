/** Where a Photonics page loads from: the renderer scheme, or the dev server while developing. */
import { app } from 'electron'

/**
 * The scheme a built renderer loads from. A page under file:// can read any local file its script
 * asks for, and a page under this scheme reaches the built renderer folder and nothing else.
 */
export const RENDERER_SCHEME = 'photonics'
export const RENDERER_HOST = 'renderer'

/** The dev server the windows load while developing, or null for a packaged app. */
export function devServerUrl(): string | null {
  const url = process.env['ELECTRON_RENDERER_URL']
  return url && !app.isPackaged ? url : null
}

/** Whether `url`, a page URL or an origin, is on the renderer scheme or the dev server. */
export function isRendererOrigin(url: string | undefined): boolean {
  const parsed = parseUrl(url)
  if (parsed === null) {
    return false
  }
  if (parsed.protocol === `${RENDERER_SCHEME}:` && parsed.host === RENDERER_HOST) {
    return true
  }
  const devServer = parseUrl(devServerUrl() ?? undefined)
  return devServer !== null && parsed.origin === devServer.origin
}

function parseUrl(url: string | undefined): URL | null {
  if (!url) {
    return null
  }
  try {
    return new URL(url)
  } catch {
    return null
  }
}
