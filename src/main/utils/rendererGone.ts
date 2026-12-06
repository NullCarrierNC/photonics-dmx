import type { WebContents } from 'electron'

/**
 * Call `onGone` once, the first time the page reloads, navigates, closes or stops running. The
 * returned function removes the listeners without calling it.
 *
 * A navigation counts once it commits a new document. `did-navigate` fires for the main frame
 * only and never for the in-app router's same-document moves, and a navigation `will-navigate`
 * denies never commits, so the page that started it is still there.
 */
export function onRendererGone(
  webContents: WebContents,
  onGone: (reason: string) => void,
): () => void {
  let settled = false

  const onNavigated = (): void => settle('navigated')
  const onDestroyed = (): void => settle('closed')
  const onProcessGone = (): void => settle('stopped')

  const detach = (): void => {
    webContents.off('did-navigate', onNavigated)
    webContents.off('destroyed', onDestroyed)
    webContents.off('render-process-gone', onProcessGone)
  }
  const settle = (reason: string): void => {
    if (settled) {
      return
    }
    settled = true
    detach()
    onGone(reason)
  }

  webContents.once('destroyed', onDestroyed)
  webContents.once('render-process-gone', onProcessGone)
  webContents.on('did-navigate', onNavigated)
  return () => {
    settled = true
    detach()
  }
}
