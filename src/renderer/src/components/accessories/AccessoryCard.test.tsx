/** @jest-environment jsdom */
import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { smokeMachine } from '../../../../photonics-dmx/tests/helpers/accessories'
import type { TriggeredAccessory } from '../../../../photonics-dmx/types/accessories'
import { lightingPrefsAtom } from '../../atoms'
import AccessoryCard from './AccessoryCard'

function renderCard(
  overrides: Partial<TriggeredAccessory>,
  prefs: Record<string, unknown> = {},
  onTest: (edge: 'down' | 'up') => void = jest.fn(),
) {
  const accessory = smokeMachine(overrides)
  renderWithProviders(
    <AccessoryCard
      accessory={accessory}
      state={undefined}
      conflicts={[]}
      busy={false}
      onToggleEnabled={jest.fn()}
      onToggleOutput={jest.fn()}
      onTest={onTest}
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

describe('AccessoryCard Hold to test', () => {
  function holdButton() {
    const onTest = jest.fn<(edge: 'down' | 'up') => void>()
    renderCard({}, {}, onTest)
    return { button: screen.getByRole('button', { name: 'Hold to test' }), onTest }
  }

  it('presses on the pointer going down and releases on it going up', () => {
    const { button, onTest } = holdButton()

    fireEvent.pointerDown(button, { button: 0 })
    fireEvent.pointerUp(button)

    expect(onTest.mock.calls).toEqual([['down'], ['up']])
  })

  it('ignores a press with another mouse button', () => {
    const { button, onTest } = holdButton()

    fireEvent.pointerDown(button, { button: 2 })

    expect(onTest).not.toHaveBeenCalled()
  })

  it.each([
    ['the pointer leaves it', (button: HTMLElement) => fireEvent.pointerLeave(button)],
    ['the pointer is cancelled', (button: HTMLElement) => fireEvent.pointerCancel(button)],
    ['it loses focus', (button: HTMLElement) => fireEvent.blur(button)],
    ['the window loses focus', () => fireEvent.blur(window)],
    ['the card goes away', () => cleanup()],
  ])('releases when %s', (_, release) => {
    const { button, onTest } = holdButton()

    fireEvent.pointerDown(button, { button: 0 })
    act(() => {
      release(button)
    })

    expect(onTest.mock.calls).toEqual([['down'], ['up']])
  })

  it.each([' ', 'Enter'])('presses while %j is held, once however long it repeats', (key) => {
    const { button, onTest } = holdButton()

    fireEvent.keyDown(button, { key })
    fireEvent.keyDown(button, { key, repeat: true })
    fireEvent.keyUp(button, { key })

    expect(onTest.mock.calls).toEqual([['down'], ['up']])
  })

  it('sends nothing on a release without a press', () => {
    const { button, onTest } = holdButton()

    fireEvent.pointerUp(button)
    fireEvent.pointerLeave(button)

    expect(onTest).not.toHaveBeenCalled()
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
      'Not routed to sACN. Turn on a second DMX output in Preferences to choose where this accessory goes.',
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
