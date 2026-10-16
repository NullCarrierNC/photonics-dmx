import type { EventEmitter } from 'node:events'
import { RENDERER_PAGE_URL } from './rendererEvent'

/**
 * The events a window's web contents emits as its page navigates, in Electron's order. A
 * navigation starts, then commits a new document only if `will-navigate` allowed it.
 */

/** The page loads a new document, as a reload does. */
export function reloadPage(page: EventEmitter): void {
  page.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
  page.emit('did-navigate', {}, RENDERER_PAGE_URL)
}

/** The page starts a navigation the app denies, as a file dropped on the window does. */
export function denyNavigation(page: EventEmitter): void {
  page.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
}

/** The in-app router moves the page, and a subframe loads a document of its own. */
export function routePage(page: EventEmitter): void {
  page.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true })
  page.emit('did-navigate-in-page', {}, `${RENDERER_PAGE_URL}#/next`, true)
  page.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false })
}
