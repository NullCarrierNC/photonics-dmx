/** @jest-environment jsdom */
import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { confirmRequestAtom, dmxSetupTabAtom } from '../atoms'
import { useUnloadGuard } from '../hooks/useUnloadGuard'

jest.mock(
  '../ipcApi',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcApiMock')>(
      '@renderer/tests/helpers/ipcApiMock',
    ).ipcApiMock,
)

let templatesUnsaved = false

function TemplatesStub(): React.JSX.Element {
  useUnloadGuard(templatesUnsaved)
  return <p>templates tab</p>
}

jest.mock('./LightTemplates', () => ({ __esModule: true, default: () => TemplatesStub() }))
jest.mock('./LightsLayout', () => ({ __esModule: true, default: () => <p>layout tab</p> }))
jest.mock('./DmxAccessories', () => ({
  __esModule: true,
  default: () => <p>accessories tab</p>,
}))
jest.mock('./DmxConsole', () => ({ __esModule: true, default: () => <p>console tab</p> }))

import DmxSetup from './DmxSetup'

afterEach(() => {
  cleanup()
  templatesUnsaved = false
})

describe('DmxSetup', () => {
  it('opens on Light Templates and switches to Light Layout', () => {
    const { store } = renderWithProviders(<DmxSetup />)

    expect(screen.getByText('templates tab')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: 'Light Layout' }))

    expect(screen.getByText('layout tab')).toBeInTheDocument()
    expect(screen.queryByText('templates tab')).toBeNull()
    expect(store.get(dmxSetupTabAtom)).toBe('layout')
  })

  it('offers the DMX Accessories and DMX Console tabs, in that order', () => {
    renderWithProviders(<DmxSetup />)

    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      'Light Templates',
      'Light Layout',
      'DMX Accessories',
      'DMX Console',
    ])
    fireEvent.click(screen.getByRole('tab', { name: 'DMX Accessories' }))
    expect(screen.getByText('accessories tab')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: 'DMX Console' }))
    expect(screen.getByText('console tab')).toBeInTheDocument()
  })

  it('reopens on the tab the user left it on', () => {
    renderWithProviders(<DmxSetup />, { seed: (set) => set(dmxSetupTabAtom, 'layout') })

    expect(screen.getByRole('tab', { name: 'Light Layout' }).getAttribute('aria-selected')).toBe(
      'true',
    )
    expect(screen.getByText('layout tab')).toBeInTheDocument()
  })

  it('stays on a tab with unsaved changes when the user keeps them', async () => {
    templatesUnsaved = true
    const { store } = renderWithProviders(<DmxSetup />)

    fireEvent.click(screen.getByRole('tab', { name: 'Light Layout' }))
    expect(store.get(confirmRequestAtom)?.title).toBe('Unsaved changes')
    await act(async () => store.get(confirmRequestAtom)!.resolve(false))

    expect(store.get(dmxSetupTabAtom)).toBe('templates')
    expect(screen.getByText('templates tab')).toBeInTheDocument()
  })

  it('switches once the user discards the unsaved changes', async () => {
    templatesUnsaved = true
    const { store } = renderWithProviders(<DmxSetup />)

    fireEvent.click(screen.getByRole('tab', { name: 'Light Layout' }))
    await act(async () => store.get(confirmRequestAtom)!.resolve(true))

    expect(store.get(dmxSetupTabAtom)).toBe('layout')
    expect(screen.getByText('layout tab')).toBeInTheDocument()
  })
})
