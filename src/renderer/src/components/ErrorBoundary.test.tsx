/** @jest-environment jsdom */
import { describe, expect, it } from '@jest/globals'
import { render, screen } from '@testing-library/react'
import { textContrast, type Theme } from '@renderer/tests/helpers/tailwindContrast'
import { ErrorBoundary } from './ErrorBoundary'

function Broken(): never {
  throw new Error('Layout failed to load')
}

/** The main window's page area and the pop-out windows' root. */
const SURFACES = ['bg-gray-200 dark:bg-gray-800', 'bg-gray-100 dark:bg-gray-900']
const CASES = SURFACES.flatMap((surface) =>
  (['light', 'dark'] as const).map((theme): [string, Theme] => [surface, theme]),
)

describe('ErrorBoundary', () => {
  it.each(CASES)('shows its fallback readably on %s in %s mode', (surface, theme) => {
    render(
      <div className={surface}>
        <ErrorBoundary name="Test">
          <Broken />
        </ErrorBoundary>
      </div>,
    )
    const heading = screen.getByRole('heading', { name: 'Something went wrong' })
    const message = screen.getByText('Layout failed to load')
    expect(textContrast(heading, theme)).toBeGreaterThanOrEqual(4.5)
    expect(textContrast(message, theme)).toBeGreaterThanOrEqual(4.5)
  })
})
