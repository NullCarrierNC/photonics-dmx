/** @jest-environment jsdom */
import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { PageTabPanel, PageTabs, type PageTab } from './PageTabs'

type Tab = 'one' | 'two'

const TABS: PageTab<Tab>[] = [
  { id: 'one', label: 'One' },
  { id: 'two', label: 'Two' },
]

function renderTabs(onSelect: (tab: Tab) => void | Promise<boolean>, selected: Tab = 'one') {
  return render(
    <>
      <PageTabs baseId="t" label="Things" tabs={TABS} selected={selected} onSelect={onSelect} />
      <PageTabPanel baseId="t" tab="one" selected={selected}>
        first panel
      </PageTabPanel>
      <PageTabPanel baseId="t" tab="two" selected={selected}>
        second panel
      </PageTabPanel>
    </>,
  )
}

afterEach(() => {
  cleanup()
})

describe('PageTabs', () => {
  it('ties each tab to its panel and mounts only the selected panel', () => {
    renderTabs(() => {})

    const panel = screen.getByRole('tabpanel')
    expect(panel.getAttribute('aria-labelledby')).toBe(screen.getByRole('tab', { name: 'One' }).id)
    expect(screen.getByText('first panel')).toBeInTheDocument()
    expect(screen.queryByText('second panel')).toBeNull()
  })

  it('selects a clicked tab', () => {
    const onSelect = jest.fn<(tab: Tab) => void>()
    renderTabs(onSelect)

    fireEvent.click(screen.getByRole('tab', { name: 'Two' }))

    expect(onSelect).toHaveBeenCalledWith('two')
  })

  it('moves focus once an asynchronous switch goes ahead', async () => {
    renderTabs(async () => true)

    await act(async () => {
      fireEvent.keyDown(screen.getByRole('tab', { name: 'One' }), { key: 'ArrowRight' })
    })

    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Two' }))
  })

  it('leaves focus where it was when the page refuses the switch', async () => {
    renderTabs(async () => false)
    const first = screen.getByRole('tab', { name: 'One' })
    first.focus()

    await act(async () => {
      fireEvent.keyDown(first, { key: 'End' })
    })

    expect(document.activeElement).toBe(first)
  })
})
