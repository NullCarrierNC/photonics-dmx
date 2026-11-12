/** @jest-environment jsdom */
import { describe, expect, it, jest } from '@jest/globals'
import { screen } from '@testing-library/react'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { textContrast, type Theme } from '@renderer/tests/helpers/tailwindContrast'
import { currentPageAtom } from '../atoms'
import { Pages } from '../types'
import Header from './Header'

jest.mock(
  '../ipcApi',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcApiMock')>(
      '@renderer/tests/helpers/ipcApiMock',
    ).ipcApiMock,
)

/** The bar App draws the header on. */
const HEADER_BAR = 'h-16 bg-gray-800 dark:bg-gray-950 text-white'

function renderOnBar(): void {
  renderWithProviders(
    <div className={HEADER_BAR}>
      <Header />
    </div>,
    { seed: (set) => set(currentPageAtom, Pages.DmxSetup) },
  )
}

describe('Header', () => {
  it.each<Theme>(['light', 'dark'])('shows the page title readably in %s mode', (theme) => {
    renderOnBar()
    const title = screen.getByRole('heading', { name: 'DMX Setup' })
    expect(textContrast(title, theme)).toBeGreaterThanOrEqual(4.5)
  })

  it('rings the help button on keyboard focus only', () => {
    renderOnBar()
    const help = screen.getByRole('button', { name: 'Help' })
    expect(help).toHaveClass('focus-visible:ring-2', 'focus-visible:ring-blue-500')
    expect(help).not.toHaveClass('focus:ring-2')
  })
})
