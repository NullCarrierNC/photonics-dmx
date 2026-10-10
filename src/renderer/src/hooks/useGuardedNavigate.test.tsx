/** @jest-environment jsdom */
import { describe, expect, it, jest } from '@jest/globals'
import { act } from '@testing-library/react'
import { renderHookWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { confirmRequestAtom, currentPageAtom } from '../atoms'
import { Pages } from '../types'
import { useGuardedNavigate } from './useGuardedNavigate'
import { useUnloadGuard } from './useUnloadGuard'

jest.mock(
  '../ipcApi',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcApiMock')>(
      '@renderer/tests/helpers/ipcApiMock',
    ).ipcApiMock,
)

function renderOn(page: Pages, unsaved: boolean) {
  return renderHookWithProviders(
    () => {
      useUnloadGuard(unsaved)
      return useGuardedNavigate()
    },
    { seed: (set) => set(currentPageAtom, page) },
  )
}

describe('useGuardedNavigate', () => {
  it('switches page straight away when nothing is unsaved', async () => {
    const { result, store } = renderOn(Pages.LightLayout, false)

    await act(async () => expect(await result.current(Pages.Notifications)).toBe(true))

    expect(store.get(currentPageAtom)).toBe(Pages.Notifications)
    expect(store.get(confirmRequestAtom)).toBeNull()
  })

  it('stays on Light Layout when the user keeps their unsaved edits', async () => {
    const { result, store } = renderOn(Pages.LightLayout, true)

    let switched: Promise<boolean> = Promise.resolve(true)
    act(() => {
      switched = result.current(Pages.Notifications)
    })
    expect(store.get(confirmRequestAtom)?.title).toBe('Unsaved changes')
    await act(async () => {
      store.get(confirmRequestAtom)!.resolve(false)
      store.set(confirmRequestAtom, null)
    })

    expect(await switched).toBe(false)
    expect(store.get(currentPageAtom)).toBe(Pages.LightLayout)
  })

  it('leaves Light Layout when the user discards their edits', async () => {
    const { result, store } = renderOn(Pages.LightLayout, true)

    let switched: Promise<boolean> = Promise.resolve(false)
    act(() => {
      switched = result.current(Pages.Notifications)
    })
    await act(async () => {
      store.get(confirmRequestAtom)!.resolve(true)
      store.set(confirmRequestAtom, null)
    })

    expect(await switched).toBe(true)
    expect(store.get(currentPageAtom)).toBe(Pages.Notifications)
  })

  it('asks before leaving any page that guards unsaved changes', () => {
    const { result, store } = renderOn(Pages.MyLights, true)

    act(() => void result.current(Pages.Notifications))

    expect(store.get(confirmRequestAtom)?.title).toBe('Unsaved changes')
    expect(store.get(currentPageAtom)).toBe(Pages.MyLights)
  })

  it('asks nothing when the page asked for is the one shown', async () => {
    const { result, store } = renderOn(Pages.LightLayout, true)

    await act(async () => expect(await result.current(Pages.LightLayout)).toBe(true))

    expect(store.get(confirmRequestAtom)).toBeNull()
  })
})
