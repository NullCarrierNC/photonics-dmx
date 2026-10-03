import type { WebContents } from 'electron'

/**
 * Call `onGone` once, the first time the page reloads, navigates, closes or stops running. The
 * returned function removes the listeners without calling it.
 */
export function onRendererGone(
  webContents: WebContents,
  onGone: (reason: string) => void,
): () => void {
  let settled = false

  const onNavigate = (details: { isMainFrame: boolean; isSameDocument: boolean }): void => {
    // A same-document navigation is the in-app router moving between pages, which the page itself
    // handles. Only a real document load takes the page's renderer state with it.
    if (details.isMainFrame && !details.isSameDocument) {
      settle('navigated')
    }
  }
  const onDestroyed = (): void => settle('closed')
  const onProcessGone = (): void => settle('stopped')

  const detach = (): void => {
    webContents.off('did-start-navigation', onNavigate)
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
  webContents.on('did-start-navigation', onNavigate)
  return () => {
    settled = true
    detach()
  }
}
