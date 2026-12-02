/**
 * The warnings and errors a page forwards to main's log file, and the bounds both ends hold them
 * to. Every field is plain text, so nothing structured crosses the bridge.
 */

export const FORWARDED_LOG_LEVELS = ['warn', 'error'] as const

export type ForwardedLogLevel = (typeof FORWARDED_LOG_LEVELS)[number]

/** One renderer log entry on its way to the log file. */
export interface RendererLogEntry {
  level: ForwardedLogLevel
  /** The page logger's scope. */
  scope: string
  message: string
  /** The entry's data arguments, each already turned into text. */
  details: string[]
}

export const RENDERER_LOG_LIMITS = {
  /** Warnings, and separately errors, a page forwards in one window before it drops the rest. */
  burst: 20,
  windowMs: 60_000,
  scopeChars: 80,
  messageChars: 1000,
  detailChars: 4000,
  details: 4,
} as const

/**
 * How many times main's limits a page cuts its text to before it sends it. Main writes the home
 * folder as `~` and then cuts to its own limits, so the page's cut only bounds the size that
 * crosses and main's cut decides where the text ends.
 */
export const PAGE_CLIP_HEADROOM = 4

/** `text` cut to `max` characters, marked when it was cut. */
export function clipLogText(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)} [truncated]` : text
}
