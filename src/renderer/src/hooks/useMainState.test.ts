/** @jest-environment jsdom */
import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, renderHook } from '@testing-library/react'
import { emitIpc, resetIpcListenerStub } from '@renderer/tests/helpers/ipcListenerStub'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import type { LifecyclePhase } from '../../../shared/ipcTypes'
import { onPush, useMainState } from './useMainState'

jest.mock(
  '../utils/ipcHelpers',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcListenerStub')>(
      '@renderer/tests/helpers/ipcListenerStub',
    ).ipcListenerStub,
)

/** Reads main answers by hand, in whatever order a test resolves them. */
function deferredReads() {
  const pending: Array<{ resolve: (value: LifecyclePhase) => void; reject: (e: unknown) => void }> =
    []
  const read = jest.fn(
    () =>
      new Promise<LifecyclePhase>((resolve, reject) => {
        pending.push({ resolve, reject })
      }),
  )
  return { read, pending }
}

function mirror(read: () => Promise<LifecyclePhase>) {
  const applied: LifecyclePhase[] = []
  const failures: boolean[] = []
  const hook = renderHook(() =>
    useMainState({
      read,
      apply: (value) => applied.push(value),
      failed: (_error, newest) => failures.push(newest),
      pushes: [onPush(RENDERER_RECEIVE.LIFECYCLE_PHASE_CHANGED, (phase) => applied.push(phase))],
      rereadOn: [RENDERER_RECEIVE.CONTROLLERS_RESTARTED],
    }),
  )
  return { hook, applied, failures }
}

describe('useMainState', () => {
  beforeEach(() => {
    resetIpcListenerStub()
  })

  it('applies the first read', async () => {
    const { read, pending } = deferredReads()
    const { applied } = mirror(read)

    await act(async () => pending[0].resolve('running'))

    expect(applied).toEqual(['running'])
  })

  it('keeps a push that lands before the read answers', async () => {
    const { read, pending } = deferredReads()
    const { applied } = mirror(read)

    act(() => emitIpc(RENDERER_RECEIVE.LIFECYCLE_PHASE_CHANGED, 'failed'))
    await act(async () => pending[0].resolve('running'))

    expect(applied).toEqual(['failed'])
  })

  it('reads again on a notice and keeps only the newest answer', async () => {
    const { read, pending } = deferredReads()
    const { applied } = mirror(read)

    act(() => emitIpc(RENDERER_RECEIVE.CONTROLLERS_RESTARTED, undefined))
    await act(async () => pending[1].resolve('running'))
    await act(async () => pending[0].resolve('initializing'))

    expect(read).toHaveBeenCalledTimes(2)
    expect(applied).toEqual(['running'])
  })

  it('reads again when asked', async () => {
    const { read, pending } = deferredReads()
    const { hook, applied } = mirror(read)
    await act(async () => pending[0].resolve('running'))

    act(() => hook.result.current())
    await act(async () => pending[1].resolve('consoleMode'))

    expect(applied).toEqual(['running', 'consoleMode'])
  })

  it('drops every answer and push once unmounted', async () => {
    const { read, pending } = deferredReads()
    const { hook, applied, failures } = mirror(read)

    hook.unmount()
    emitIpc(RENDERER_RECEIVE.LIFECYCLE_PHASE_CHANGED, 'failed')
    await act(async () => pending[0].reject(new Error('gone')))

    expect(applied).toEqual([])
    expect(failures).toEqual([false])
  })

  it('reports whether a failed read was the newest', async () => {
    const { read, pending } = deferredReads()
    const { failures } = mirror(read)

    act(() => emitIpc(RENDERER_RECEIVE.CONTROLLERS_RESTARTED, undefined))
    await act(async () => pending[0].reject(new Error('stale')))
    await act(async () => pending[1].reject(new Error('newest')))

    expect(failures).toEqual([false, true])
  })
})
