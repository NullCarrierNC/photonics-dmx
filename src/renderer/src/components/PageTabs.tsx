import React from 'react'

export interface PageTab<T extends string> {
  id: T
  label: string
}

const tabId = (baseId: string, tab: string): string => `${baseId}-${tab}-tab`
const panelId = (baseId: string, tab: string): string => `${baseId}-${tab}-panel`

interface PageTabsProps<T extends string> {
  /** From `useId()`, shared with the page's {@link PageTabPanel}s. */
  baseId: string
  label: string
  tabs: readonly PageTab<T>[]
  selected: T
  /**
   * Selects a tab. A page that may refuse the switch returns a promise of whether it switched, and
   * keyboard focus follows only a switch that happened.
   */
  onSelect: (tab: T) => void | Promise<boolean>
}

/**
 * A page's row of tabs. Arrow keys move between the tabs and select as they go, and Home and End
 * jump to either end.
 */
export function PageTabs<T extends string>({
  baseId,
  label,
  tabs,
  selected,
  onSelect,
}: PageTabsProps<T>): React.JSX.Element {
  const select = (tab: T, focus: boolean): void => {
    const focusTab = (): void => {
      if (focus) document.getElementById(tabId(baseId, tab))?.focus()
    }
    const switched = onSelect(tab)
    if (switched instanceof Promise) {
      void switched.then((done) => done && focusTab())
      return
    }
    focusTab()
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const count = tabs.length
    const current = tabs.findIndex((tab) => tab.id === selected)
    const moves: Partial<Record<string, number>> = {
      ArrowRight: (current + 1) % count,
      ArrowLeft: (current - 1 + count) % count,
      Home: 0,
      End: count - 1,
    }
    const target = moves[event.key]
    if (target === undefined) return
    event.preventDefault()
    select(tabs[target].id, true)
  }

  return (
    <div
      role="tablist"
      aria-label={label}
      onKeyDown={handleKeyDown}
      className="flex flex-wrap gap-1 border-b border-gray-200 dark:border-gray-600 pb-2">
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          id={tabId(baseId, tab.id)}
          aria-selected={selected === tab.id}
          aria-controls={panelId(baseId, tab.id)}
          tabIndex={selected === tab.id ? 0 : -1}
          onClick={() => select(tab.id, false)}
          className={`rounded-t-md px-3 py-2 text-sm font-medium transition-colors ${
            selected === tab.id
              ? 'bg-gray-200 text-gray-900 dark:bg-gray-700 dark:text-white'
              : 'text-gray-600 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-gray-800'
          }`}>
          {tab.label}
        </button>
      ))}
    </div>
  )
}

interface PageTabPanelProps<T extends string> {
  baseId: string
  tab: T
  selected: T
  className?: string
  children: React.ReactNode
}

/** One tab's panel. Its content mounts only while the tab is selected. */
export function PageTabPanel<T extends string>({
  baseId,
  tab,
  selected,
  className = 'space-y-2',
  children,
}: PageTabPanelProps<T>): React.JSX.Element {
  return (
    <div
      role="tabpanel"
      id={panelId(baseId, tab)}
      aria-labelledby={tabId(baseId, tab)}
      hidden={selected !== tab}
      className={className}>
      {selected === tab && children}
    </div>
  )
}
