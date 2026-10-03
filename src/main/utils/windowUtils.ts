import { BrowserWindow } from 'electron'
import type { RuntimeBroadcaster } from '../../photonics-dmx/runtime/broadcaster'
import { RENDERER_RECEIVE } from '../../shared/ipcChannels'
import { NodeExecutionTelemetry } from './nodeExecutionTelemetry'
import type { NodeExecutionPayload } from '../../shared/ipc/eventTypes'

export const sendToAllWindows = (channel: string, payload: unknown): void => {
  const windows = BrowserWindow.getAllWindows()
  if (windows.length === 0) {
    return
  }

  for (const window of windows) {
    window.webContents.send(channel, payload)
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
