/** @jest-environment jsdom */
import { describe, expect, it } from '@jest/globals'
import { render, screen } from '@testing-library/react'
import StrobeChannelPreviewNotice from './StrobeChannelPreviewNotice'
import {
  ConfigStrobeType,
  FixtureTypes,
  type LightingConfiguration,
  type RgbLight,
} from '../../../photonics-dmx/types'

function makeRgbLight(overrides: Partial<RgbLight> = {}): RgbLight {
  return {
    id: 'l-1',
    fixtureId: 't-1',
    position: 1,
    fixture: FixtureTypes.RGB,
    label: 'PAR',
    name: 'PAR',
    isStrobeEnabled: false,
    channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 },
    ...overrides,
  }
}

function makeRgbWithStrobeChannel(overrides: Partial<RgbLight> = {}): RgbLight {
  return makeRgbLight({
    isStrobeEnabled: true,
    channels: {
      masterDimmer: 1,
      red: 2,
      green: 3,
      blue: 4,
      strobeChannel: 5,
    },
    ...overrides,
  })
}

function makeConfig(overrides: Partial<LightingConfiguration> = {}): LightingConfiguration {
  return {
    numLights: 0,
    lightLayout: { id: 'two-rows', label: 'Two Rows (one in front of the other)' },
    strobeType: ConfigStrobeType.AllCapable,
    frontLights: [],
    backLights: [],
    strobeLights: [],
    ...overrides,
  }
}

describe('StrobeChannelPreviewNotice', () => {
  it('renders nothing when the rig has no strobe-channel lights', () => {
    const { container } = render(
      <StrobeChannelPreviewNotice lightingConfig={makeConfig({ frontLights: [makeRgbLight()] })} />,
    )
    expect(container.firstChild).toBeNull()
  })

  it('renders nothing for a strobe-channel light left off "Use as strobe"', () => {
    const config = makeConfig({
      frontLights: [makeRgbWithStrobeChannel({ isStrobeEnabled: false })],
    })
    const { container } = render(<StrobeChannelPreviewNotice lightingConfig={config} />)
    expect(container.firstChild).toBeNull()
  })

  it.each([ConfigStrobeType.Dedicated, ConfigStrobeType.None])(
    'renders nothing for a marked front light on a %s rig, whose front lights never strobe',
    (strobeType) => {
      const config = makeConfig({ strobeType, frontLights: [makeRgbWithStrobeChannel()] })
      const { container } = render(<StrobeChannelPreviewNotice lightingConfig={config} />)
      expect(container.firstChild).toBeNull()
    },
  )

  it('counts a strobe-channel light in the Dedicated strobe row, marked or not', () => {
    const rowLight = makeRgbWithStrobeChannel({
      id: 'row',
      group: 'strobe',
      isStrobeEnabled: false,
    })
    render(
      <StrobeChannelPreviewNotice
        lightingConfig={makeConfig({
          strobeType: ConfigStrobeType.Dedicated,
          strobeLights: [rowLight],
        })}
      />,
    )
    expect(screen.getByRole('status').textContent).toMatch(/1 light has a hardware strobe channel/i)
  })

  it('renders nothing when the lightingConfig is null', () => {
    const { container } = render(<StrobeChannelPreviewNotice lightingConfig={null} />)
    expect(container.firstChild).toBeNull()
  })

  it('renders nothing for a light whose strobe channel has no address', () => {
    const unset = makeRgbLight({
      isStrobeEnabled: true,
      channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, strobeChannel: 0 },
    })
    const { container } = render(
      <StrobeChannelPreviewNotice lightingConfig={makeConfig({ frontLights: [unset] })} />,
    )
    expect(container.firstChild).toBeNull()
  })

  it('renders a singular count for one strobe-channel light', () => {
    render(
      <StrobeChannelPreviewNotice
        lightingConfig={makeConfig({ frontLights: [makeRgbWithStrobeChannel()] })}
      />,
    )
    const banner = screen.getByRole('status')
    expect(banner.textContent).toMatch(/1 light has a hardware strobe channel/i)
    expect(banner.textContent).toMatch(/appear/i)
    expect(banner.textContent).toMatch(/solid/i)
  })

  it('renders a plural count for multiple strobe-channel lights', () => {
    render(
      <StrobeChannelPreviewNotice
        lightingConfig={makeConfig({
          frontLights: [
            makeRgbWithStrobeChannel({ id: 'a' }),
            makeRgbWithStrobeChannel({ id: 'b' }),
          ],
          backLights: [makeRgbWithStrobeChannel({ id: 'c' })],
        })}
      />,
    )
    expect(screen.getByRole('status').textContent).toMatch(
      /3 lights have a hardware strobe channel/i,
    )
  })

  it('applies the className prop alongside the default styling', () => {
    render(
      <StrobeChannelPreviewNotice
        className="mb-3"
        lightingConfig={makeConfig({ frontLights: [makeRgbWithStrobeChannel()] })}
      />,
    )
    expect(screen.getByRole('status').className).toMatch(/mb-3/)
  })
})
