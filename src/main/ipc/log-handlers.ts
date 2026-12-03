import { IpcMain } from 'electron'
import type { WindowManager } from '../WindowManager'
import { RENDERER_SEND } from '../../shared/ipcChannels'
import { createLogger } from '../../shared/logger'
import {
  clipLogText,
  FORWARDED_LOG_LEVELS,
  RENDERER_LOG_LIMITS,
  type RendererLogEntry,
} from '../../shared/rendererLog'
import { isPlainObject, isStringArray, validateStringUnion } from './validation/primitives'
import { refusesSender } from './senderOrigin'
import { currentHomeDir, logFileHomeMask } from '../logging/fileLogSink'
const log = createLogger('log-handlers')

const { scopeChars, messageChars, detailChars, details } = RENDERER_LOG_LIMITS

/** `text` on one line, each carriage return and line feed a space. */
const oneLine = (text: string): string => text.replace(/[\r\n]/g, ' ')

/**
 * A page's log entry with its text cut to the limits and its scope and message on one line, or
 * null when it is not one. Each text has the home folder written as `~` before it is cut, so this
 * cut never leaves part of the home folder's path behind.
 */
function parseRendererLogEntry(
  payload: unknown,
  maskHome: (text: string) => string,
): RendererLogEntry | null {
  if (!isPlainObject(payload)) return null
  const level = validateStringUnion(payload.level, FORWARDED_LOG_LEVELS, 'level')
  const { scope, message } = payload
  if (!level.ok || typeof scope !== 'string' || typeof message !== 'string') return null
  if (!isStringArray(payload.details)) return null
  const clip = (text: string, max: number): string => clipLogText(maskHome(text), max)
  return {
    level: level.value,
    scope: clip(oneLine(scope), scopeChars),
    message: clip(oneLine(message), messageChars),
    details: payload.details.slice(0, details).map((detail) => clip(detail, detailChars)),
  }
}

/**
 * Writes a page's warning or error through main's logger, under `windowLabel`, the window main
 * found for the sending page, with `maskHome` writing the home folder as `~` in its text. A
 * payload that is not a log entry writes nothing.
 */
export function writeRendererLogEntry(
  windowLabel: string | null,
  payload: unknown,
  maskHome: (text: string) => string,
): void {
  const entry = parseRendererLogEntry(payload, maskHome)
  if (!entry) return
  const windowLog = createLogger(`Renderer:${windowLabel ?? 'unknown'}`)
  windowLog[entry.level](`[${entry.scope}] ${entry.message}`, ...entry.details)
}

export function setupLogHandlers(
  ipcMain: IpcMain,
  windowManager: Pick<WindowManager, 'windowLabelOf'>,
): void {
  const maskHome = logFileHomeMask(currentHomeDir())
  ipcMain.on(RENDERER_SEND.LOG_ENTRY, (event, payload: unknown) => {
    if (refusesSender(event, RENDERER_SEND.LOG_ENTRY, log)) {
      return
    }
    writeRendererLogEntry(windowManager.windowLabelOf(event.sender.id), payload, maskHome)
  })
}
