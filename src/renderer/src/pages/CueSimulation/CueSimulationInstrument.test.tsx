/** @jest-environment jsdom */
import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import CueSimulationInstrument from './CueSimulationInstrument'

const renderPanel = () =>
  renderWithProviders(
    <CueSimulationInstrument
      selectedInstrument="guitar"
      onInstrumentChange={jest.fn()}
      onSimulateNote={jest.fn()}
      disabled={false}>
      <span>Star Power</span>
    </CueSimulationInstrument>,
  )

const header = () => screen.getByRole('button', { name: 'Instruments & Star Power' })

describe('CueSimulationInstrument', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('starts collapsed', () => {
    renderPanel()

    expect(header()).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('Notes')).toBeNull()
    expect(screen.queryByText('Star Power')).toBeNull()
  })

  it('shows the instrument, the notes and the controls it is given once opened', () => {
    renderPanel()

    fireEvent.click(header())

    expect(header()).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('Notes')).toBeTruthy()
    expect(screen.getByText('Star Power')).toBeTruthy()
  })

  it('opens as it was left on the next visit', async () => {
    const { unmount } = renderPanel()
    fireEvent.click(header())
    unmount()

    renderPanel()

    await waitFor(() => expect(header()).toHaveAttribute('aria-expanded', 'true'))
  })
})
