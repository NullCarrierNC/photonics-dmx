/** @jest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, renderHook } from '@testing-library/react'
import { useLayoutEffect } from 'react'
import { RENDERER_RECEIVE } from '../../../../../shared/ipcChannels'
import { resetLogConfiguration, setLogSink, type LogEntry } from '../../../../../shared/logger'
import { useActiveNodes } from './useActiveNodes'
import * as ipcApi from '../../../ipcApi'
import { resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import {
  emitIpc,
  ipcSubscribers,
  resetIpcListenerStub,
} from '@renderer/tests/helpers/ipcListenerStub'

jest.mock(
  '../../../ipcApi',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcApiMock')>(
      '@renderer/tests/helpers/ipcApiMock',
    ).ipcApiMock,
)

jest.mock(
  '../../../utils/ipcHelpers',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcListenerStub')>(
      '@renderer/tests/helpers/ipcListenerStub',
    ).ipcListenerStub,
)

function emit(type: 'activated' | 'deactivated', cueId: string, nodeId: string): void {
  act(() => {
    emitIpc(RENDERER_RECEIVE.NODE_EXECUTION, [{ type, cueId, nodeId, timestamp: 0 }])
  })
}

function advance(ms: number): void {
  act(() => {
    jest.advanceTimersByTime(ms)
  })
}

/** Long enough for a queued animation frame to run. */
const FRAME_MS = 20

beforeEach(() => {
  jest.useFakeTimers()
  resetIpcListenerStub()
  resetIpcApiMock()
})

afterEach(() => {
  jest.useRealTimers()
})

describe('useActiveNodes', () => {
  it('highlights a node of the current graph from the next frame', () => {
    const { result } = renderHook(() => useActiveNodes('cue-1'))
    emit('activated', 'cue-1', 'n1')
    expect(result.current.has('n1')).toBe(false)

    advance(FRAME_MS)
    expect([...result.current]).toEqual(['n1'])
  })

  it('ignores nodes from another graph', () => {
    const { result } = renderHook(() => useActiveNodes('cue-1'))
    emit('activated', 'cue-2', 'n1')
    advance(FRAME_MS)
    expect(result.current.size).toBe(0)
  })

  it('keeps a finished node lit for the minimum highlight time', () => {
    const { result } = renderHook(() => useActiveNodes('cue-1'))
    emit('activated', 'cue-1', 'n1')
    advance(FRAME_MS)
    emit('deactivated', 'cue-1', 'n1')

    advance(299)
    expect(result.current.has('n1')).toBe(true)

    advance(1 + FRAME_MS)
    expect(result.current.has('n1')).toBe(false)
  })

  it('stays lit when the node runs again before the minimum time is up', () => {
    const { result } = renderHook(() => useActiveNodes('cue-1'))
    emit('activated', 'cue-1', 'n1')
    advance(FRAME_MS)
    emit('deactivated', 'cue-1', 'n1')
    advance(100)
    emit('activated', 'cue-1', 'n1')

    advance(500)
    expect(result.current.has('n1')).toBe(true)
  })

  it('clears every highlight when the graph closes', () => {
    const { result, rerender } = renderHook(({ id }) => useActiveNodes(id), {
      initialProps: { id: 'cue-1' as string | null },
    })
    emit('activated', 'cue-1', 'n1')
    advance(FRAME_MS)

    rerender({ id: null })
    expect(result.current.size).toBe(0)
  })

  it('starts each graph opened in turn with nothing lit', () => {
    const { result, rerender } = renderHook(({ id }) => useActiveNodes(id), {
      initialProps: { id: 'cue-a' },
    })
    emit('activated', 'cue-a', 'n1')
    advance(FRAME_MS)

    rerender({ id: 'cue-b' })
    emit('deactivated', 'cue-a', 'n1')
    advance(1000)
    expect(result.current.size).toBe(0)

    rerender({ id: 'cue-a' })
    advance(5000)
    expect(result.current.size).toBe(0)
  })

  it('lights a node of the new graph reported as the switch commits', () => {
    const { result, rerender } = renderHook(
      ({ id }) => {
        const active = useActiveNodes(id)
        useLayoutEffect(() => {
          if (id !== 'cue-b') return
          emitIpc(RENDERER_RECEIVE.NODE_EXECUTION, [
            { type: 'activated', cueId: 'cue-a', nodeId: 'n1', timestamp: 0 },
            { type: 'activated', cueId: 'cue-b', nodeId: 'n2', timestamp: 0 },
          ])
        }, [id])
        return active
      },
      { initialProps: { id: 'cue-a' } },
    )

    rerender({ id: 'cue-b' })
    advance(FRAME_MS)

    expect([...result.current]).toEqual(['n2'])
  })

  it('lights a node that went on and off within one batch', () => {
    const { result } = renderHook(() => useActiveNodes('cue-1'))
    act(() => {
      emitIpc(RENDERER_RECEIVE.NODE_EXECUTION, [
        { type: 'activated', cueId: 'cue-1', nodeId: 'n1', timestamp: 0 },
        { type: 'deactivated', cueId: 'cue-1', nodeId: 'n1', timestamp: 0 },
      ])
    })
    advance(FRAME_MS)
    expect([...result.current]).toEqual(['n1'])

    advance(300 + FRAME_MS)
    expect(result.current.size).toBe(0)
  })

  it('watches node execution while a graph is open', () => {
    const watch = jest.mocked(ipcApi.watchNodeExecution)
    const { rerender, unmount } = renderHook(({ id }) => useActiveNodes(id), {
      initialProps: { id: null as string | null },
    })
    expect(watch).not.toHaveBeenCalled()

    rerender({ id: 'cue-1' })
    expect(watch.mock.calls).toEqual([[true]])

    rerender({ id: 'cue-2' })
    expect(watch.mock.calls).toEqual([[true]])

    unmount()
    expect(watch.mock.calls).toEqual([[true], [false]])
  })

  it('logs a refused or failed watch', async () => {
    jest.useRealTimers()
    const entries: LogEntry[] = []
    setLogSink((entry) => {
      entries.push(entry)
    })
    try {
      const failure = new Error('window closed')
      const watch = jest.mocked(ipcApi.watchNodeExecution)
      watch.mockRejectedValueOnce(failure)
      watch.mockResolvedValueOnce({ success: false, error: 'refused' })
      const { unmount } = renderHook(() => useActiveNodes('cue-1'))
      unmount()
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(watch.mock.calls).toEqual([[true], [false]])
      expect(entries).toHaveLength(2)
      expect(entries).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ level: 'error', data: [failure] }),
          expect.objectContaining({ level: 'warn', data: ['refused'] }),
        ]),
      )
    } finally {
      resetLogConfiguration()
    }
  })

  it('stops listening on unmount', () => {
    const { unmount } = renderHook(() => useActiveNodes('cue-1'))
    expect(ipcSubscribers(RENDERER_RECEIVE.NODE_EXECUTION)).toHaveLength(1)
    unmount()
    expect(ipcSubscribers(RENDERER_RECEIVE.NODE_EXECUTION)).toEqual([])
  })
})
