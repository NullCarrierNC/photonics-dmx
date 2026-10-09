import { useCallback } from 'react'
import { useStore } from 'jotai'
import { currentPageAtom, lightsLayoutHasUnsavedChangesAtom } from '../atoms'
import { Pages } from '../types'
import { useConfirm } from './useConfirm'

/**
 * Switches the main window's page, asking first when it would leave Light Layout with unsaved
 * edits. Resolves true when the page switched, false when the user stayed.
 */
export function useGuardedNavigate(): (page: Pages) => Promise<boolean> {
  const store = useStore()
  const confirm = useConfirm()
  return useCallback(
    async (page: Pages) => {
      const leavingUnsavedLayout =
        store.get(currentPageAtom) === Pages.LightLayout &&
        page !== Pages.LightLayout &&
        store.get(lightsLayoutHasUnsavedChangesAtom)
      if (leavingUnsavedLayout) {
        const leave = await confirm({
          title: 'Unsaved changes',
          message: 'You have unsaved changes to this layout. Leave without saving?',
          confirmLabel: 'Discard changes',
          danger: true,
        })
        if (!leave) return false
      }
      store.set(currentPageAtom, page)
      return true
    },
    [store, confirm],
  )
}
