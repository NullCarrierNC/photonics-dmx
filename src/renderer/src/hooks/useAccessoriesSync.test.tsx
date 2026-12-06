/** @jest-environment jsdom */
import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { act, waitFor } from '@testing-library/react'
import { renderHookWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { ipcApiMock, resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import { emitIpc, resetIpcListenerStub } from '@renderer/tests/helpers/ipcListenerStub'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import { smokeMachine } from '../../../photonics-dmx/tests/helpers/accessories'
import { accessoriesAtom, accessoriesLoadedAtom, accessoryStatesAtom } from '../state/accessories'
import { useAccessoriesSync } from './useAccessoriesSync'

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

describe('useAccessoriesSync', () => {
  it('reads the list and the states from main', async () => {
    ipcApiMock.getAccessories.mockImplementation(async () => [smokeMachine()])
    ipcApiMock.getAccessoryStates.mockImplementation(async () => [
      { id: 'smoke-1', phase: 'firing', remainingMs: 900 },
    ])

    const { store } = renderHookWithProviders(() => useAccessoriesSync())

    await waitFor(() => expect(store.get(accessoriesLoadedAtom)).toBe(true))
    expect(store.get(accessoriesAtom)).toEqual([smokeMachine()])
    await waitFor(() => expect(store.get(accessoryStatesAtom)['smoke-1']?.phase).toBe('firing'))
  })

  it('follows a save and a state change announced by main', async () => {
    const { store } = renderHookWithProviders(() => useAccessoriesSync())
    await waitFor(() => expect(store.get(accessoriesLoadedAtom)).toBe(true))

    act(() => emitIpc(RENDERER_RECEIVE.ACCESSORIES_CHANGED, [smokeMachine({ name: 'Hazer' })]))
    act(() =>
      emitIpc(RENDERER_RECEIVE.ACCESSORY_STATES_CHANGED, [
        { id: 'smoke-1', phase: 'cooldown', remainingMs: 2000 },
      ]),
    )

    expect(store.get(accessoriesAtom)[0]?.name).toBe('Hazer')
    expect(store.get(accessoryStatesAtom)['smoke-1']?.phase).toBe('cooldown')
  })

  it('keeps an announced list over a read that answers later', async () => {
    let answer: (list: ReturnType<typeof smokeMachine>[]) => void = () => {}
    ipcApiMock.getAccessories.mockImplementation(() => new Promise((resolve) => (answer = resolve)))
    const { store } = renderHookWithProviders(() => useAccessoriesSync())

    act(() => emitIpc(RENDERER_RECEIVE.ACCESSORIES_CHANGED, [smokeMachine({ name: 'New' })]))
    await act(async () => answer([smokeMachine({ name: 'Old' })]))

    expect(store.get(accessoriesAtom)[0]?.name).toBe('New')
  })

  it('keeps announced states over a read that answers later', async () => {
    type States = Awaited<ReturnType<typeof ipcApiMock.getAccessoryStates>>
    let answer: (states: States) => void = () => {}
    ipcApiMock.getAccessoryStates.mockImplementation(
      () => new Promise<States>((resolve) => (answer = resolve)),
    )
    const { store } = renderHookWithProviders(() => useAccessoriesSync())

    act(() =>
      emitIpc(RENDERER_RECEIVE.ACCESSORY_STATES_CHANGED, [
        { id: 'smoke-1', phase: 'idle', remainingMs: 0 },
      ]),
    )
    await act(async () => answer([{ id: 'smoke-1', phase: 'firing', remainingMs: 900 }]))

    expect(store.get(accessoryStatesAtom)['smoke-1']?.phase).toBe('idle')
  })
})
