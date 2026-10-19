/** @jest-environment jsdom */
import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { act, renderHook, waitFor } from '@testing-library/react'
import { ipcApiMock, resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import { emitIpc, resetIpcListenerStub } from '@renderer/tests/helpers/ipcListenerStub'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import type { LifecyclePhase } from '../../../shared/ipcTypes'
import { useLifecyclePhase } from './useLifecyclePhase'

jest.mock(
  '../ipcApi',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcApiMock')>(
      '@renderer/tests/helpers/ipcApiMock',
    ).ipcApiMock,
)
jest.mock(
  '../utils/ipcHelpers',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcListenerStub')>(
      '@renderer/tests/helpers/ipcListenerStub',
    ).ipcListenerStub,
)

afterEach(() => {
  resetIpcApiMock()
  resetIpcListenerStub()
})

describe('useLifecyclePhase', () => {
  it('seeds the phase from main', async () => {
    ipcApiMock.getLifecyclePhase.mockImplementation(async () => 'consoleMode')

    const { result } = renderHook(() => useLifecyclePhase())

    await waitFor(() => expect(result.current).toBe('consoleMode'))
  })

  it('keeps a pushed phase over a seed that answers after it', async () => {
    let answerSeed!: (phase: LifecyclePhase) => void
    ipcApiMock.getLifecyclePhase.mockImplementation(
      () =>
        new Promise<LifecyclePhase>((resolve) => {
          answerSeed = resolve
        }),
    )
    const { result } = renderHook(() => useLifecyclePhase())

    act(() => emitIpc(RENDERER_RECEIVE.LIFECYCLE_PHASE_CHANGED, 'running'))
    await act(async () => answerSeed('restarting'))

    expect(result.current).toBe('running')
  })
})
