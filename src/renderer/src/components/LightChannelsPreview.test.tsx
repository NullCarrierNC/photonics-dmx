/** @jest-environment jsdom */
import { afterEach, describe, expect, it } from '@jest/globals'
import { cleanup, render, screen } from '@testing-library/react'
import { customFixture, rgbFixture } from '../../../photonics-dmx/tests/helpers/testFixtures'
import type { DmxFixture } from '../../../photonics-dmx/types'
import LightChannelsPreview from './LightChannelsPreview'

afterEach(() => cleanup())

function renderCard(light: DmxFixture): HTMLElement {
  const { container } = render(
    <LightChannelsPreview light={light} onSelect={() => undefined} isHighlighted={false} />,
  )
  return container.firstElementChild as HTMLElement
}

const RGB = { masterDimmer: 1, red: 2, green: 3, blue: 4 }

describe('LightChannelsPreview', () => {
  it('shows a channel at 0 as not used on a usable card', () => {
    const card = renderCard(
      rgbFixture({
        channels: { ...RGB, green: 0 },
        extraChannels: [{ type: 'fixed', channel: 0, value: 40 }],
      }),
    )

    expect(screen.getAllByText('Not used')).toHaveLength(2)
    expect(card.className).not.toContain('bg-red-500')
  })

  it('marks a light with no master dimmer as unusable', () => {
    const card = renderCard(rgbFixture({ channels: { ...RGB, masterDimmer: 0 } }))

    expect(card.className).toContain('bg-red-500')
    expect(screen.queryByText('Not used')).toBeNull()
  })

  it('shows a fixed channel with its held value', () => {
    renderCard(
      rgbFixture({ channels: RGB, extraChannels: [{ type: 'fixed', channel: 5, value: 40 }] }),
    )

    expect(screen.getByText('5 = 40')).toBeTruthy()
  })
})

describe('LightChannelsPreview on a custom light', () => {
  it('is usable with a first channel', () => {
    const card = renderCard(
      customFixture({
        extraChannels: [
          { type: 'red', channel: 1 },
          { type: 'green', channel: 0 },
        ],
      }),
    )

    expect(card.className).not.toContain('bg-red-500')
    expect(screen.getAllByText('Not used')).toHaveLength(1)
  })

  it('is unusable while its first channel has no number', () => {
    const card = renderCard(customFixture({ extraChannels: [{ type: 'red', channel: 0 }] }))

    expect(card.className).toContain('bg-red-500')
    expect(screen.queryByText('Not used')).toBeNull()
  })
})
