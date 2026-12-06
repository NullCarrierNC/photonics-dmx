/**
 * Main-process only: appends log lines to daily `photonics-YYYY-MM-DD.log` under `logsDir`.
 * A page's warnings and errors reach it through main's logger. Its other lines stay on the
 * devtools console.
 */

import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import * as util from 'util'
import type { LogEntry, LogSink } from '../../shared/logger'
import { homeFolderMask } from './homeFolderMask'

const DAILY_LOG_RE = /^photonics-(\d{4})-(\d{2})-(\d{2})\.log$/

export type FileLogSinkOptions = {
  logsDir: string
  /** How many full calendar days of files to keep (default 30). */
  retentionDays?: number
  /** Bytes a single day's file may reach before further lines are dropped (default 64MB). */
  maxBytesPerDay?: number
  /** Bytes past the cap that errors alone may still use (default 4MB). */
  errorReserveBytes?: number
  /** Injected for tests. */
  clock?: () => number
  /** The folder every line writes as `~` (default `os.homedir()`). */
  homeDir?: string
}

/**
 * Cap for one day's file. Rotation is by date alone, so without a size bound a fault that logs on
 * a per-frame path fills the disk over a long show. Hitting the cap drops further lines for that
 * day rather than truncating what is already written, and says so once.
 */
const DEFAULT_MAX_BYTES_PER_DAY = 64 * 1024 * 1024

/**
 * How far past the cap errors alone may keep writing.
 *
 * A cap that silences errors as well takes the account of whatever filled the file with it, which
 * is the opposite of what the file is for. This bounds how much a sustained fault can add.
 */
const ERROR_RESERVE_BYTES = 4 * 1024 * 1024

/**
 * How long after a write stream error the sink waits before it opens a fresh stream for the day.
 * Lines logged meanwhile are dropped, so a disk that stays full costs one console error per wait
 * rather than one per line.
 */
const REOPEN_AFTER_ERROR_MS = 5000

function localDateKeyFromMs(ms: number): string {
  const d = new Date(ms)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/** The daily log file a line written at `ms` belongs in. */
export function dailyLogFilePath(logsDir: string, ms: number): string {
  return path.join(logsDir, `photonics-${localDateKeyFromMs(ms)}.log`)
}

function startOfLocalDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}

/**
 * Prune `photonics-YYYY-MM-DD.log` files with a file date before `today - retentionDays`.
 * Failures are logged to `console.warn` and never throw.
 */
export function pruneOldLogFiles(
  logsDir: string,
  retentionDays: number,
  clock: () => number = Date.now,
): void {
  try {
    if (!fs.existsSync(logsDir)) {
      return
    }
    const now = clock()
    const todayStart = startOfLocalDay(new Date(now))
    const cutoff = todayStart - retentionDays * 24 * 60 * 60 * 1000
    const entries = fs.readdirSync(logsDir, { withFileTypes: true })
    for (const ent of entries) {
      if (!ent.isFile()) {
        continue
      }
      const m = DAILY_LOG_RE.exec(ent.name)
      if (!m) {
        continue
      }
      const fileDate = new Date(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10))
      const fileStart = startOfLocalDay(fileDate)
      if (fileStart < cutoff) {
        const p = path.join(logsDir, ent.name)
        try {
          fs.unlinkSync(p)
        } catch (e) {
          // eslint-disable-next-line no-console -- file sink is allowed to use console when file logging itself fails
          console.warn(`[fileLogSink] Could not delete old log file ${p}:`, e)
        }
      }
    }
  } catch (e) {
    // eslint-disable-next-line no-console
    console.warn(`[fileLogSink] Prune failed for ${logsDir}:`, e)
  }
}

function safeSerializeData(data: unknown[]): string {
  if (data.length === 0) {
    return ''
  }
  const parts: string[] = []
  for (const item of data) {
    parts.push(serializeValue(item))
  }
  return ` ${parts.join(' ')}`
}

function serializeValue(v: unknown): string {
  if (v instanceof Error) {
    return JSON.stringify({
      name: v.name,
      message: v.message,
      stack: v.stack,
    })
  }
  try {
    return JSON.stringify(v)
  } catch {
    return util.inspect(v, { depth: 4, breakLength: Infinity })
  }
}

/** The user's home folder, or an empty string where the OS cannot say. */
export function currentHomeDir(): string {
  try {
    return os.homedir()
  } catch {
    return ''
  }
}

/**
 * The mask a log file line goes through. It writes `homeDir` as `~`, also by the short name the
 * temp folder's path gives it on Windows.
 */
export function logFileHomeMask(homeDir: string): (line: string) => string {
  return homeFolderMask(homeDir, { tempDir: os.tmpdir() })
}

function formatLine(iso: string, entry: LogEntry): string {
  const dataSuffix = entry.data.length > 0 ? safeSerializeData(entry.data) : ''
  return `${iso} [${entry.level}] [${entry.scope}] ${entry.message}${dataSuffix}\n`
}

/**
 * Create a `LogSink` that appends to a daily log file, rotating at local midnight, capping each
 * day's file and pruning old files at creation and on each rotation. Every line writes the home
 * folder as `~`.
 */
export function createFileLogSink(options: FileLogSinkOptions): {
  sink: LogSink
  close: () => Promise<void>
} {
  const retentionDays = options.retentionDays ?? 30
  const maxBytesPerDay = options.maxBytesPerDay ?? DEFAULT_MAX_BYTES_PER_DAY
  const errorReserveBytes = options.errorReserveBytes ?? ERROR_RESERVE_BYTES
  const clock = options.clock ?? Date.now
  const maskHome = logFileHomeMask(options.homeDir ?? currentHomeDir())
  const { logsDir } = options

  fs.mkdirSync(logsDir, { recursive: true })
  pruneOldLogFiles(logsDir, retentionDays, clock)

  let currentDateKey: string | null = null
  let currentStream: fs.WriteStream | null = null
  let bytesThisDay = 0
  /** How far past the day's cap the console has been told the file is. */
  let capReported: 'none' | 'errorsOnly' | 'full' = 'none'
  let closed = false
  /** Set after a stream error: no stream opens before this time. */
  let reopenAtMs: number | null = null
  // Streams that have been rotated away (or are the final stream) and are flushing to disk.
  // close() awaits these so a file is never read back before its buffered writes have landed.
  const flushing: Promise<void>[] = []

  // Ends a stream and resolves once it has finished flushing its buffer to disk, or once it has
  // failed and been destroyed, which leaves nothing to flush.
  function endStream(s: fs.WriteStream): Promise<void> {
    if (s.destroyed) {
      return Promise.resolve()
    }
    return new Promise((resolve) => {
      s.once('finish', () => resolve())
      s.once('close', () => resolve())
      s.end()
    })
  }

  function openStreamForDateKey(dateKey: string): void {
    const filePath = path.join(logsDir, `photonics-${dateKey}.log`)
    const s = fs.createWriteStream(filePath, { flags: 'a' })
    s.setMaxListeners(20)
    s.on('error', (err) => {
      // eslint-disable-next-line no-console
      console.error(`[fileLogSink] Write stream error for ${filePath}:`, err)
      // A failed stream destroys itself, so the next line after the wait opens a fresh one.
      if (currentStream === s) {
        currentStream = null
        currentDateKey = null
        reopenAtMs = clock() + REOPEN_AFTER_ERROR_MS
      }
    })
    currentStream = s
    currentDateKey = dateKey
    // Appending, so start from what the file already holds rather than zero.
    try {
      bytesThisDay = fs.statSync(filePath).size
    } catch {
      bytesThisDay = 0
    }
    capReported = 'none'
  }

  const sink: LogSink = (entry: LogEntry) => {
    // Ahead of the rotation branch, so a closed sink opens nothing.
    if (closed) {
      return
    }
    if (reopenAtMs !== null) {
      if (clock() < reopenAtMs) {
        return
      }
      reopenAtMs = null
    }
    const key = localDateKeyFromMs(clock())
    if (key !== currentDateKey) {
      if (currentStream) {
        // Track the rotated-away stream's flush so close() can await it, otherwise the
        // previous day's last lines may not have reached disk yet when the file is read.
        flushing.push(endStream(currentStream))
        currentStream = null
        currentDateKey = null
      }
      pruneOldLogFiles(logsDir, retentionDays, clock)
      openStreamForDateKey(key)
    }
    if (!currentStream) {
      return
    }
    const iso = new Date(clock()).toISOString()
    const line = maskHome(formatLine(iso, entry))
    // The cap keeps a runaway from filling the disk, and an error is the one thing worth the space
    // past it, since whatever filled the file is usually the thing being diagnosed. Everything
    // below error stops here.
    if (bytesThisDay >= maxBytesPerDay) {
      const spent = bytesThisDay >= maxBytesPerDay + errorReserveBytes
      reportCap(spent ? 'full' : 'errorsOnly')
      if (entry.level !== 'error' || spent) {
        return
      }
    }
    bytesThisDay += Buffer.byteLength(line)
    currentStream.write(line)
  }

  /**
   * Say once per stage, on the console, that the day's file has reached its cap and keeps only
   * errors, and then that the error reserve is spent too.
   */
  function reportCap(stage: 'errorsOnly' | 'full'): void {
    if (capReported === stage || capReported === 'full') {
      return
    }
    capReported = stage
    const message =
      stage === 'errorsOnly'
        ? `log reached ${maxBytesPerDay} bytes, keeping only errors for today, up to ${errorReserveBytes} more bytes.`
        : `log used its ${errorReserveBytes}-byte error reserve, dropping every further line for today.`
    // eslint-disable-next-line no-console
    console.error(`[fileLogSink] ${currentDateKey} ${message}`)
  }

  return {
    sink,
    close: () => {
      // Terminal: the sink accepts nothing after this, and no stream outlives the flush.
      closed = true
      if (currentStream) {
        flushing.push(endStream(currentStream))
        currentStream = null
        currentDateKey = null
      }
      return Promise.all(flushing).then(() => undefined)
    },
  }
}
