/** @jest-environment jsdom */
import { afterEach, describe, expect, it } from '@jest/globals'
import { cleanup, screen } from '@testing-library/react'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { lightingPrefsAtom } from '../../atoms'
import LightsLayoutIntro from './LightsLayoutIntro'

const DIRECT_NOTE = /legacy Direct Processing mode/

function renderIntro(processingMode?: 'direct' | 'cue') {
  renderWithProviders(<LightsLayoutIntro />, {
    seed: (set) => {
      set(lightingPrefsAtom, processingMode ? { rb3Prefs: { processingMode } } : {})
    },
  })
}

afterEach(() => cleanup())

describe('LightsLayoutIntro RB3 Direct mode note', () => {
  it('shows the note while RB3 runs in Direct mode', () => {
    renderIntro('direct')
    expect(screen.getByText(DIRECT_NOTE)).toBeInTheDocument()
  })

  it.each([['cue' as const], [undefined]])('hides the note when the mode is %s', (mode) => {
    renderIntro(mode)
    expect(screen.queryByText(DIRECT_NOTE)).not.toBeInTheDocument()
  })
})
