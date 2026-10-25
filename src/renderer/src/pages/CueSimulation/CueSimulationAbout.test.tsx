/** @jest-environment jsdom */
import { describe, expect, it } from '@jest/globals'
import { render, screen } from '@testing-library/react'
import CueSimulationAbout from './CueSimulationAbout'

describe('CueSimulationAbout', () => {
  it('points to the Preferences page for the enabled cue groups', () => {
    render(<CueSimulationAbout isOpen onToggle={() => undefined} />)

    expect(
      screen.getByText('Which cue groups are enabled is set in Preferences.'),
    ).toBeInTheDocument()
  })
})
