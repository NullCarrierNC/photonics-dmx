import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'

const send = jest.fn()
jest.mock('electron', () => ({
  BrowserWindow: {
    getAllWindows: () => [
      { isDestroyed: () => false, webContents: { isDestroyed: () => false, send } },
    ],
  },
}))

import { mainRuntimeBroadcaster, nodeExecutionTelemetry } from '../utils/windowUtils'
import { NODE_EXECUTION_FLUSH_MS } from '../utils/nodeExecutionTelemetry'
import { RENDERER_RECEIVE } from '../../shared/ipcChannels'

const visit = { type: 'activated', cueId: 'cue-1', nodeId: 'n1', timestamp: 0 }

beforeEach(() => {
  jest.useFakeTimers()
  send.mockClear()
})

afterEach(() => {
  nodeExecutionTelemetry.forget(1)
  jest.useRealTimers()
})

describe('mainRuntimeBroadcaster', () => {
  it('passes other channels straight to every window', () => {
    mainRuntimeBroadcaster.emit(RENDERER_RECEIVE.NODE_CUE_RUNTIME_ERROR, { nodeId: 'n1' })
    expect(send).toHaveBeenCalledWith(RENDERER_RECEIVE.NODE_CUE_RUNTIME_ERROR, { nodeId: 'n1' })
    expect(mainRuntimeBroadcaster.wants?.(RENDERER_RECEIVE.NODE_CUE_RUNTIME_ERROR)).toBe(true)
  })

  it('wants no node execution while no window watches', () => {
    expect(mainRuntimeBroadcaster.wants?.(RENDERER_RECEIVE.NODE_EXECUTION)).toBe(false)
    mainRuntimeBroadcaster.emit(RENDERER_RECEIVE.NODE_EXECUTION, visit)
    jest.advanceTimersByTime(NODE_EXECUTION_FLUSH_MS)
    expect(send).not.toHaveBeenCalled()
  })

  it('sends node execution to every window as one batch per frame while one watches', () => {
    nodeExecutionTelemetry.watch(1, true)
    expect(mainRuntimeBroadcaster.wants?.(RENDERER_RECEIVE.NODE_EXECUTION)).toBe(true)
    mainRuntimeBroadcaster.emit(RENDERER_RECEIVE.NODE_EXECUTION, visit)
    mainRuntimeBroadcaster.emit(RENDERER_RECEIVE.NODE_EXECUTION, visit)
    jest.advanceTimersByTime(NODE_EXECUTION_FLUSH_MS)
    expect(send.mock.calls).toEqual([[RENDERER_RECEIVE.NODE_EXECUTION, [visit]]])
  })
})
