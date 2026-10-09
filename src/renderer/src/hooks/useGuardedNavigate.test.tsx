/** @jest-environment jsdom */
import { describe, expect, it } from '@jest/globals'
import { act } from '@testing-library/react'
import { renderHookWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { confirmRequestAtom, currentPageAtom, lightsLayoutHasUnsavedChangesAtom } from '../atoms'
import { Pages } from '../types'
import { useGuardedNavigate } from './useGuardedNavigate'

function renderOn(page: Pages, unsaved: boolean) {
  return renderHookWithProviders(() => useGuardedNavigate(), {
    seed: (set) => {
      set(currentPageAtom, page)
      set(lightsLayoutHasUnsavedChangesAtom, unsaved)
    },
  })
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

  it('asks nothing when the unsaved flag belongs to a page the user is not on', async () => {
    const { result, store } = renderOn(Pages.Status, true)

    await act(async () => expect(await result.current(Pages.Notifications)).toBe(true))

    expect(store.get(confirmRequestAtom)).toBeNull()
  })
})
