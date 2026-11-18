/**
 * Sends a page's warnings and errors, its uncaught errors and its unhandled rejections to main for
 * the log file, up to a burst of each level per window, with repeats collapsed into a count. Every
 * logger entry reaches the console as well.
 */
import { consoleLogSink, setLogSink } from '../../../shared/logger'
import {
  clipLogText,
  RENDERER_LOG_LIMITS,
  type ForwardedLogLevel,
  type RendererLogEntry,
} from '../../../shared/rendererLog'
import { forwardLogEntry } from '../ipc/appShell'

const { burst, windowMs, scopeChars, messageChars, detailChars, details } = RENDERER_LOG_LIMITS

/** A data argument as text: an error as its message and stack, anything else as JSON or text. */
function asText(value: unknown): string {
  if (value instanceof Error) {
    const heading = `${value.name}: ${value.message}`
    if (!value.stack) return heading
    return value.stack.includes(value.message) ? value.stack : `${heading}\n${value.stack}`
  }
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value) ?? String(value)
  } catch {
    return Object.prototype.toString.call(value)
  }
}

function toEntry(
  level: ForwardedLogLevel,
  scope: string,
  message: string,
  data: unknown[],
): RendererLogEntry {
  return {
    level,
    scope: clipLogText(scope, scopeChars),
    message: clipLogText(message, messageChars),
    details: data.slice(0, details).map((value) => clipLogText(asText(value), detailChars)),
  }
}

/** The last forwarded entry's level, scope and message, and how many repeats of it followed. */
interface Run {
  level: ForwardedLogLevel
  scope: string
  message: string
  repeats: number
}

/**
 * Forwards up to `burst` warnings and `burst` errors in each window and counts the rest, then
 * sends one line with that count when the window ends. An entry with the same level, scope and
 * message as the one forwarded just before it is counted instead, and that count goes out as one
 * entry when a different entry arrives or the window ends.
 */
function createRateLimitedForwarder() {
  let windowEndsAt = 0
  const sent: Record<ForwardedLogLevel, number> = { warn: 0, error: 0 }
  let dropped = 0
  let run: Run | null = null
  let reportTimer: ReturnType<typeof setTimeout> | null = null

  // A failed send stays silent. The entry is on the console already, and a logged failure comes
  // back through here.
  const trySend = (entry: () => RendererLogEntry): void => {
    try {
      forwardLogEntry(entry())
    } catch {
      return
    }
  }

  const sendRepeats = (): void => {
    if (run === null || run.repeats === 0) return
    const { level, scope, message, repeats } = run
    run.repeats = 0
    trySend(() => toEntry(level, scope, `Repeated ${repeats} more times: ${message}`, []))
  }

  const endWindow = (): void => {
    if (reportTimer !== null) clearTimeout(reportTimer)
    reportTimer = null
    sendRepeats()
    const count = dropped
    dropped = 0
    sent.warn = 0
    sent.error = 0
    windowEndsAt = 0
    if (count === 0) return
    const message = `${count} more warnings and errors in the last ${windowMs / 1000} s`
    trySend(() => ({
      level: 'warn',
      scope: 'LogForwarding',
      message: `${message} were left out of the log file`,
      details: [],
    }))
  }

  const forward = (
    level: ForwardedLogLevel,
    scope: string,
    message: string,
    data: unknown[],
  ): void => {
    const now = Date.now()
    if (now >= windowEndsAt) {
      endWindow()
      windowEndsAt = now + windowMs
    }
    if (run?.level === level && run.scope === scope && run.message === message) {
      run.repeats += 1
    } else {
      sendRepeats()
      if (sent[level] < burst) {
        sent[level] += 1
        run = { level, scope, message, repeats: 0 }
        trySend(() => toEntry(level, scope, message, data))
        return
      }
      run = null
      dropped += 1
    }
    reportTimer ??= setTimeout(endWindow, windowEndsAt - now)
  }

  const stop = (): void => {
    if (reportTimer !== null) clearTimeout(reportTimer)
    reportTimer = null
  }

  return { forward, stop }
}

/** Starts forwarding this page's warnings and errors. The returned function stops it. */
export function installLogForwarding(): () => void {
  const forwarder = createRateLimitedForwarder()
  setLogSink((entry) => {
    consoleLogSink(entry)
    if (entry.level === 'warn' || entry.level === 'error') {
      forwarder.forward(entry.level, entry.scope, entry.message, entry.data)
    }
  })
  const onError = (event: ErrorEvent): void => {
    const where = `${event.message} at ${event.filename}:${event.lineno}:${event.colno}`
    forwarder.forward('error', 'Window', 'Uncaught error', [event.error ?? where])
  }
  const onRejection = (event: PromiseRejectionEvent): void => {
    forwarder.forward('error', 'Window', 'Unhandled promise rejection', [event.reason])
  }
  window.addEventListener('error', onError)
  window.addEventListener('unhandledrejection', onRejection)
  return () => {
    window.removeEventListener('error', onError)
    window.removeEventListener('unhandledrejection', onRejection)
    setLogSink(undefined)
    forwarder.stop()
  }
}
