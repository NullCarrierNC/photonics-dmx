/** @jest-environment jsdom */
import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { cleanup, screen } from '@testing-library/react'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { smokeMachine } from '../../../../photonics-dmx/tests/helpers/accessories'
import AccessoryCard from './AccessoryCard'

function renderCard(enabled: boolean) {
  const accessory = smokeMachine({ enabled })
  renderWithProviders(
    <AccessoryCard
      accessory={accessory}
      state={undefined}
      conflicts={[]}
      busy={false}
      onToggleEnabled={jest.fn()}
      onToggleOutput={jest.fn()}
      onTest={jest.fn()}
      onEdit={jest.fn()}
    />,
  )
  return accessory
}

const fadedAncestor = (element: HTMLElement): Element | null => element.closest('.opacity-60')

afterEach(() => cleanup())

describe('AccessoryCard while disabled', () => {
  it('fades the details', () => {
    const accessory = renderCard(false)
    expect(fadedAncestor(screen.getByText(accessory.name))).not.toBeNull()
  })

  it.each([
    ['the Enabled toggle', () => screen.getByRole('checkbox', { name: 'Enabled' })],
    ['Edit', () => screen.getByRole('button', { name: 'Edit' })],
  ])('keeps %s at full strength', (_, control) => {
    renderCard(false)
    expect(fadedAncestor(control())).toBeNull()
  })
})

describe('AccessoryCard while enabled', () => {
  it('fades nothing', () => {
    const accessory = renderCard(true)
    expect(fadedAncestor(screen.getByText(accessory.name))).toBeNull()
  })
})
