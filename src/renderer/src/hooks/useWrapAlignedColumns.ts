import { useCallback, useEffect, useLayoutEffect, type RefObject } from 'react'

/** Width the group labels share once the bar wraps. */
export const GROUP_LABEL_WIDTH_VAR = '--group-label-width'
/** Width the switch slots share once the bar wraps. */
export const SWITCH_SLOT_WIDTH_VAR = '--switch-slot-width'

const widest = (container: HTMLElement, selector: string): number =>
  Math.max(
    0,
    ...Array.from(container.querySelectorAll<HTMLElement>(selector), (node) =>
      Math.ceil(node.getBoundingClientRect().width),
    ),
  )

/**
 * Lines a wrapping bar of `[role="group"]` rows up in columns. While the groups fit on one line
 * every `[data-group-label]` and `[data-switch-slot]` keeps its natural width. Once they wrap, the
 * labels take the widest label's width and the slots the widest slot's, through two CSS variables
 * on the bar, so the rows line up however the groups and their switches wrap.
 */
export function useWrapAlignedColumns(barRef: RefObject<HTMLElement | null>): void {
  const align = useCallback(() => {
    const bar = barRef.current
    if (!bar) return
    bar.style.removeProperty(GROUP_LABEL_WIDTH_VAR)
    bar.style.removeProperty(SWITCH_SLOT_WIDTH_VAR)
    const groups = bar.querySelectorAll<HTMLElement>('[role="group"]')
    const wrapped = groups.length > 1 && groups[groups.length - 1].offsetTop > groups[0].offsetTop
    if (!wrapped) return
    bar.style.setProperty(GROUP_LABEL_WIDTH_VAR, `${widest(bar, '[data-group-label]')}px`)
    bar.style.setProperty(SWITCH_SLOT_WIDTH_VAR, `${widest(bar, '[data-switch-slot]')}px`)
  }, [barRef])

  // Switches come and go with preferences and running inputs, so every render re-measures.
  useLayoutEffect(align)

  useEffect(() => {
    const bar = barRef.current
    if (!bar || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(align)
    observer.observe(bar)
    return () => observer.disconnect()
  }, [barRef, align])
}
