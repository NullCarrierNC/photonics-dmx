/**
 * What may open in the system browser: https on the hosts the app links to, with no credentials
 * or port. Every page link, menu item and notice link opens through `openExternalLink`.
 */
import { shell } from 'electron'
import { createLogger } from '../shared/logger'

const log = createLogger('ExternalLinks')

/** The hosts the app's pages, menus and notices link to. */
export const EXTERNAL_LINK_HOSTS: readonly string[] = [
  'photonics.rocks',
  'github.com',
  'discord.com',
  'bsky.app',
  'www.youtube.com',
  'x.com',
  'www.reddit.com',
  'yarg.in',
  'rb3e.rbenhanced.rocks',
]

/** The parsed link when it may open in the browser, or null. */
export function parseExternalLink(raw: string): URL | null {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== 'https:') return null
  if (url.username !== '' || url.password !== '' || url.port !== '') return null
  return EXTERNAL_LINK_HOSTS.includes(url.hostname) ? url : null
}

/** Opens an allowed link in the system browser. False when the link is refused. */
export async function openExternalLink(raw: string): Promise<boolean> {
  if (!parseExternalLink(raw)) {
    log.warn(`Refused to open a link off the allowed hosts: ${raw}`)
    return false
  }
  try {
    await shell.openExternal(raw)
  } catch (error) {
    log.error(`Failed to open ${raw} externally:`, error)
  }
  return true
}
