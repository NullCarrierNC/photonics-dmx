/** @jest-environment jsdom */
import { describe, expect, it, beforeAll } from '@jest/globals'
import { screen } from '@testing-library/react'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import LeftMenu from './LeftMenu'
import { currentPageAtom, lightingPrefsAtom } from '../atoms'
import { Pages } from '../types'
import { installWindowApi } from '@renderer/tests/helpers/windowApiStub'

beforeAll(() => {
  installWindowApi()
})

function renderLeftMenu(advancedModeEnabled: boolean, isCollapsed = false) {
  return renderWithProviders(
    <LeftMenu
      isDarkMode={false}
      toggleDarkMode={() => {}}
      isCollapsed={isCollapsed}
      onToggleCollapse={() => {}}
    />,
    {
      seed: (set) => {
        set(currentPageAtom, Pages.Status)
        set(lightingPrefsAtom, { advancedModeEnabled })
      },
    },
  )
}

describe('LeftMenu', () => {
  it('lists DMX Setup as one entry for the templates and the layout', () => {
    renderLeftMenu(false)
    expect(screen.getByText('DMX Setup')).toBeInTheDocument()
    expect(screen.queryByText('My Lights')).toBeNull()
    expect(screen.queryByText('Light Layout')).toBeNull()
    expect(screen.queryByText('DMX Console')).toBeNull()
  })

  it('shows the page icons with no labels and wider spacing while collapsed', () => {
    renderLeftMenu(false, true)
    expect(screen.queryByText('Status')).toBeNull()
    expect(screen.getByTitle('Status').querySelector('svg')).toHaveClass('text-2xl')
    expect(screen.getByTitle('Status').parentElement).toHaveClass('space-y-4')
  })

  it('shows the page icons beside their labels while expanded', () => {
    renderLeftMenu(false)
    const status = screen.getByText('Status').parentElement
    expect(status?.querySelector('svg')).toHaveClass('text-2xl')
    expect(status?.parentElement).toHaveClass('space-y-2')
  })

  it('hides Cue Editor when Advanced Mode is off', () => {
    renderLeftMenu(false)
    expect(screen.queryByText('Cue Editor')).toBeNull()
  })

  it('shows Cue Editor when Advanced Mode is on', () => {
    renderLeftMenu(true)
    expect(screen.getByText('Cue Editor')).toBeInTheDocument()
  })

  it('has no Spectrum Analyzer entry, even in Advanced Mode', () => {
    renderLeftMenu(true)
    expect(screen.queryByText('Spectrum Analyzer')).toBeNull()
  })
})
