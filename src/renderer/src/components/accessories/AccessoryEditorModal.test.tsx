/** @jest-environment jsdom */
import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { cleanup, screen } from '@testing-library/react'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { smokeMachine } from '../../../../photonics-dmx/tests/helpers/accessories'
import AccessoryEditorModal from './AccessoryEditorModal'

function renderEditor(onValue: number, offValue: number) {
  renderWithProviders(
    <AccessoryEditorModal
      accessory={smokeMachine({ channels: [{ channel: 100, onValue, offValue }] })}
      onChange={jest.fn()}
      conflicts={[]}
      onSave={jest.fn()}
      onCancel={jest.fn()}
      saving={false}
    />,
  )
}

afterEach(() => cleanup())

describe('AccessoryEditorModal channel values', () => {
  it.each([
    ['below', 0, 255],
    ['equal to', 128, 128],
  ])('refuses to save a channel whose on value is %s its off value', (_, onValue, offValue) => {
    renderEditor(onValue, offValue)

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Channel 100 needs an on value above its off value',
    )
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
  })

  it('saves a channel whose on value is above its off value', () => {
    renderEditor(255, 0)

    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled()
  })
})
