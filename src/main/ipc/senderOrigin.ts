/** The check every IPC message from a page passes before main acts on it. */
import type { IpcMainEvent } from 'electron'
import type { Logger } from '../../shared/logger'
import { isRendererOrigin } from '../rendererOrigin'

type SentEvent = Pick<IpcMainEvent, 'senderFrame'>

/** Whether the frame that sent `event` shows a Photonics page. A frame that has gone shows none. */
export function isFromRenderer(event: SentEvent): boolean {
  return isRendererOrigin(event.senderFrame?.url)
}

/** Whether `event` on `channel` comes from a frame showing no Photonics page, which is logged. */
export function refusesSender(event: SentEvent, channel: string, log: Logger): boolean {
  if (isFromRenderer(event)) {
    return false
  }
  log.warn(`Refused ${channel} from ${event.senderFrame?.url ?? 'a frame that has gone'}`)
  return true
}
