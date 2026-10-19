/** @jest-environment jsdom */
/**
 * The universe field commits what the user finished typing, held to the universes sACN defines.
 */
import { describe, expect, it, jest } from '@jest/globals'
import { fireEvent, render, screen } from '@testing-library/react'
import { SacnConfigCard, type SacnConfig, type SacnInterfaceOption } from './SacnConfigCard'

const config: SacnConfig = { universe: 5, refreshRateHz: 40 }

function renderCard(): { onConfigChange: jest.Mock; universe: HTMLElement } {
  const onConfigChange = jest.fn()
  render(
    <SacnConfigCard
      config={config}
      networkInterfaces={[]}
      expanded={true}
      onToggle={jest.fn()}
      onConfigChange={onConfigChange as SacnConfigCardChange}
    />,
  )
  return { onConfigChange, universe: screen.getByLabelText('Universe') }
}

type SacnConfigCardChange = (field: keyof SacnConfig, value: string | number | boolean) => void

describe('SacnConfigCard universe field', () => {
  it('commits the lowest universe sACN defines when a lower one is typed', () => {
    const { onConfigChange, universe } = renderCard()

    fireEvent.change(universe, { target: { value: '0' } })
    fireEvent.blur(universe)

    expect(onConfigChange).toHaveBeenCalledWith('universe', 1)
  })

  it('commits a universe inside the range as typed', () => {
    const { onConfigChange, universe } = renderCard()

    fireEvent.change(universe, { target: { value: '12' } })
    fireEvent.blur(universe)

    expect(onConfigChange).toHaveBeenCalledWith('universe', 12)
  })
})

describe('SacnConfigCard network interface picker', () => {
  const en0: SacnInterfaceOption = { name: 'en0: 10.0.0.5', value: '10.0.0.5', family: 'IPv4' }

  function renderPicker(
    networkInterface: string,
    networkInterfaces: SacnInterfaceOption[] | null,
    storedLabel?: string,
  ): { onConfigChange: jest.Mock; picker: HTMLSelectElement } {
    const onConfigChange = jest.fn()
    render(
      <SacnConfigCard
        config={{ ...config, networkInterface }}
        networkInterfaces={networkInterfaces}
        storedLabel={storedLabel}
        expanded={true}
        onToggle={jest.fn()}
        onConfigChange={onConfigChange as SacnConfigCardChange}
      />,
    )
    const picker = screen.getByLabelText('Network Interface')
    if (!(picker instanceof HTMLSelectElement)) throw new Error('the picker is not a select')
    return { onConfigChange, picker }
  }

  const selectedLabel = (picker: HTMLSelectElement): string | undefined =>
    picker.selectedOptions[0]?.textContent ?? undefined

  it('shows a stored interface it does not list as selected under the label main gives it', () => {
    const { picker } = renderPicker('en9', [en0], 'en9 (not connected)')

    expect(picker.value).toBe('en9')
    expect(selectedLabel(picker)).toBe('en9 (not connected)')
  })

  it('shows a listed interface once, as selected', () => {
    const { picker } = renderPicker('10.0.0.5', [en0])

    expect(selectedLabel(picker)).toBe('en0: 10.0.0.5 (IPv4)')
    expect(screen.queryByText(/not connected/)).toBeNull()
  })

  it('shows the stored interface unmarked until the interfaces are listed', () => {
    const { picker } = renderPicker('10.0.0.5', null)

    expect(selectedLabel(picker)).toBe('10.0.0.5')
  })

  it('replaces the kept name with the interface the user picks', () => {
    const { onConfigChange, picker } = renderPicker('en9', [en0], 'en9 (not connected)')

    fireEvent.change(picker, { target: { value: '10.0.0.5' } })

    expect(onConfigChange).toHaveBeenCalledWith('networkInterface', '10.0.0.5')
  })
})
