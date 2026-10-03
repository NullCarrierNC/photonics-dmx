/** @jest-environment jsdom */
import { describe, expect, it, jest } from '@jest/globals'
import { fireEvent, render, screen } from '@testing-library/react'
import { ArtNetConfigCard, type ArtNetConfig } from './ArtNetConfigCard'

const config: ArtNetConfig = {
  host: '10.0.0.5',
  net: 0,
  subnet: 0,
  universe: 0,
  port: 6454,
  refreshRateHz: 40,
}

type ArtNetConfigChange = (field: keyof ArtNetConfig, value: string | number) => void

function renderCard(): jest.Mock {
  const onConfigChange = jest.fn()
  render(
    <ArtNetConfigCard
      config={config}
      expanded={true}
      onToggle={jest.fn()}
      onConfigChange={onConfigChange as ArtNetConfigChange}
    />,
  )
  return onConfigChange
}

function commit(label: string, typed: string): void {
  const field = screen.getByLabelText(label)
  fireEvent.change(field, { target: { value: typed } })
  fireEvent.blur(field)
}

describe('ArtNetConfigCard address fields', () => {
  it.each([
    ['Net', 'net', '500', 127],
    ['Subnet', 'subnet', '99', 15],
    ['Universe', 'universe', '99', 15],
    ['Port', 'port', '99999', 65535],
  ])(
    'commits the highest %s dmxnet accepts when a higher one is typed',
    (label, field, typed, top) => {
      const onConfigChange = renderCard()

      commit(label, typed)

      expect(onConfigChange).toHaveBeenCalledWith(field, top)
    },
  )

  it('commits a port below the registered range as typed', () => {
    const onConfigChange = renderCard()

    commit('Port', '80')

    expect(onConfigChange).toHaveBeenCalledWith('port', 80)
  })

  it('offers Net, Subnet and Universe as the whole address', () => {
    renderCard()

    expect(screen.queryByLabelText('Sub Universe')).toBeNull()
  })
})
