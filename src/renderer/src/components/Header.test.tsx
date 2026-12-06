/** @jest-environment jsdom */
import { readFileSync } from 'fs'
import { join } from 'path'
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

/** The classes on the bar App draws the header on, read from App itself. */
const HEADER_BAR = ((): string => {
  const app = readFileSync(join(__dirname, '../App.tsx'), 'utf8')
  const bar = /className="([^"]+)">\s*<HeaderProjects \/>/.exec(app)
  if (!bar) throw new Error('App.tsx draws no bar around <HeaderProjects />')
  return bar[1]
})()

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

  it('offers help as one focusable link to the docs', () => {
    renderOnBar()
    const help = screen.getByRole('link', { name: 'Help' })
    expect(help).toHaveAttribute('href', 'https://photonics.rocks/docs/')
    expect(help.closest('button')).toBeNull()
    expect(help.querySelectorAll('a, button, [tabindex]')).toHaveLength(0)
  })

  it('rings the help link on keyboard focus only', () => {
    renderOnBar()
    const help = screen.getByRole('link', { name: 'Help' })
    expect(help).toHaveClass('focus-visible:ring-2', 'focus-visible:ring-blue-500')
    expect(help).not.toHaveClass('focus:ring-2')
  })
})
