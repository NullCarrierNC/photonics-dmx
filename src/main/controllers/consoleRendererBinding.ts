import type { WebContents } from 'electron'
import { createLogger } from '../../shared/logger'
import { onRendererGone } from '../utils/rendererGone'

const log = createLogger('consoleRendererBinding')

/**
 * Tie console mode to the page that opened it.
 *
 * The console holds the publisher in manual output until something disables it, and only the page
 * does. A page that reloads, navigates or stops running leaves the rig on its last manual frame
 * with cue output locked out, so leave console mode when the page that opened it goes away.
 *
 * Binding twice for one console session is harmless: the first signal releases and the rest are
 * ignored, and `disableConsoleMode` is a no-op when the console is already closed.
 */
export function bindConsoleModeToRenderer(
  webContents: WebContents,
  disableConsoleMode: () => Promise<unknown>,
): void {
  onRendererGone(webContents, (reason) => {
    log.info(`Leaving console mode: the page ${reason}`)
    disableConsoleMode().catch((err) => {
      log.error('Error leaving console mode:', err)
    })
  })
}

/**
 * Whether the page has gone since this call. A console entry waits its turn on the lifecycle queue,
 * and the page that asked can close, crash or reload before the entry runs.
 */
export function watchRendererPresence(webContents: WebContents): {
  hasGone: () => boolean
  stop: () => void
} {
  let gone = false
  const stop = onRendererGone(webContents, () => {
    gone = true
  })
  return { hasGone: () => gone, stop }
}
