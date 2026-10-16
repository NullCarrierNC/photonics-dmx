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

function renderLeftMenu(advancedModeEnabled: boolean) {
  return renderWithProviders(
    <LeftMenu
      isDarkMode={false}
      toggleDarkMode={() => {}}
      isCollapsed={false}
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
