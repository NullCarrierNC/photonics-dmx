/** @jest-environment jsdom */
import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { cleanup, screen } from '@testing-library/react'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { smokeMachine } from '../../../../photonics-dmx/tests/helpers/accessories'
import type { TriggeredAccessory } from '../../../../photonics-dmx/types/accessories'
import { lightingPrefsAtom } from '../../atoms'
import AccessoryCard from './AccessoryCard'

function renderCard(overrides: Partial<TriggeredAccessory>, prefs: Record<string, unknown> = {}) {
  const accessory = smokeMachine(overrides)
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
    { seed: (set) => set(lightingPrefsAtom, prefs) },
  )
  return accessory
}

const fadedAncestor = (element: HTMLElement): Element | null => element.closest('.opacity-60')

afterEach(() => cleanup())

describe('AccessoryCard while disabled', () => {
  it('fades the details', () => {
    const accessory = renderCard({ enabled: false })
    expect(fadedAncestor(screen.getByText(accessory.name))).not.toBeNull()
  })

  it.each([
    ['the Enabled toggle', () => screen.getByRole('checkbox', { name: 'Enabled' })],
    ['Edit', () => screen.getByRole('button', { name: 'Edit' })],
  ])('keeps %s at full strength', (_, control) => {
    renderCard({ enabled: false })
    expect(fadedAncestor(control())).toBeNull()
  })
})

describe('AccessoryCard while enabled', () => {
  it('fades nothing', () => {
    const accessory = renderCard({ enabled: true })
    expect(fadedAncestor(screen.getByText(accessory.name))).toBeNull()
  })
})

describe('AccessoryCard routed to none of the enabled DMX outputs', () => {
  it('says how to route it while one output is enabled', () => {
    renderCard(
      { outputs: ['artnet'] },
      { dmxOutputConfig: { sacnEnabled: true, artNetEnabled: false } },
    )

    expect(screen.getByRole('note')).toHaveTextContent(
      'Not routed to sACN. Turn on a second DMX output in Settings to choose where this accessory goes.',
    )
  })

  it('asks for an adapter while the adapter choice shows', () => {
    renderCard(
      { outputs: ['enttecpro'] },
      { dmxOutputConfig: { sacnEnabled: true, artNetEnabled: true } },
    )

    expect(screen.getByRole('note')).toHaveTextContent(
      'Tick at least one DMX adapter, or the accessory reaches no wire.',
    )
  })
})
