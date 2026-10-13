import { BrowserWindow } from 'electron'
import type { RuntimeBroadcaster } from '../../photonics-dmx/runtime/broadcaster'
import { RENDERER_RECEIVE } from '../../shared/ipcChannels'
import { NodeExecutionTelemetry } from './nodeExecutionTelemetry'
import type { NodeExecutionPayload } from '../../shared/ipc/eventTypes'
import { createLogger } from '../../shared/logger'

const log = createLogger('windowUtils')

/** Channels a send has already failed on, so each logs once. */
const failedChannels = new Set<string>()

/**
 * Sends to every open window. A window being torn down is skipped, and a send that throws is
 * logged, so a closing window never throws into the code that sent.
 */
export const sendToAllWindows = (channel: string, payload: unknown): void => {
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed() || window.webContents.isDestroyed()) continue
    try {
      window.webContents.send(channel, payload)
    } catch (error) {
      if (failedChannels.has(channel)) continue
      failedChannels.add(channel)
      log.warn(`Could not send ${channel} to a window:`, error)
    }
  }
}

/** The node execution messages every window gets while one watches or debug is on. */
export const nodeExecutionTelemetry = new NodeExecutionTelemetry((batch) =>
  sendToAllWindows(RENDERER_RECEIVE.NODE_EXECUTION, batch),
)

export const mainRuntimeBroadcaster: RuntimeBroadcaster = {
  emit(channel: string, payload: unknown): void {
    if (channel === RENDERER_RECEIVE.NODE_EXECUTION) {
      nodeExecutionTelemetry.record(payload as NodeExecutionPayload)
      return
    }
    sendToAllWindows(channel, payload)
  },
  wants(channel: string): boolean {
    return channel !== RENDERER_RECEIVE.NODE_EXECUTION || nodeExecutionTelemetry.isWanted()
  },
}

/** True when at least one BrowserWindow exists (for IPC preview send validation). */
export function hasBrowserWindows(): boolean {
  return BrowserWindow.getAllWindows().length > 0
}
