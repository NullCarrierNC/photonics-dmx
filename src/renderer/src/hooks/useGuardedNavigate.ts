import { useCallback } from 'react'
import { useStore } from 'jotai'
import { currentPageAtom } from '../atoms'
import { Pages } from '../types'
import { useConfirm, type ConfirmOptions } from './useConfirm'
import { pageHasUnsavedChanges } from './useUnloadGuard'

/** The question a page asks before its unsaved changes are dropped. */
export const DISCARD_UNSAVED_CHANGES: ConfirmOptions = {
  title: 'Unsaved changes',
  message: 'You have unsaved changes. Leave without saving?',
  confirmLabel: 'Discard changes',
  danger: true,
}

/**
 * Switches the main window's page, asking first when the page it leaves holds unsaved changes
 * (any page that guards them with `useUnloadGuard`). Resolves true when the page switched, false
 * when the user stayed.
 */
export function useGuardedNavigate(): (page: Pages) => Promise<boolean> {
  const store = useStore()
  const confirm = useConfirm()
  return useCallback(
    async (page: Pages) => {
      const leavingUnsaved = store.get(currentPageAtom) !== page && pageHasUnsavedChanges()
      if (leavingUnsaved && !(await confirm(DISCARD_UNSAVED_CHANGES))) return false
      store.set(currentPageAtom, page)
      return true
    },
    [store, confirm],
  )
}
