/** @jest-environment jsdom */
/**
 * Behaviour of the per-light channel card, which is the editor for the offset model: the user sets
 * a master dimmer and every other channel is re-derived from the template's own offsets.
 *
 * The card is fully prop-driven, so what is pinned here is the shape of the light it hands back
 * through `onChange`, the cap that keeps a fixture inside the universe, and the notice that
 * explains the cap rather than applying it silently.
 */
import { describe, expect, it, jest, beforeEach, afterEach } from '@jest/globals'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import {
  ConfigStrobeType,
  DMX_CHANNEL_MAX,
  FixtureTypes,
  normalizeFixtureConfig,
  type DmxLight,
  type ExtraChannel,
  type LightingConfiguration,
  type RgbFixture,
  type RgbLight,
  type RgbMovingHeadLight,
  type SavedFixture,
} from '../../../photonics-dmx/types'
import {
  customFixture,
  customLight,
  rgbMovingHeadFixture,
  rgbMovingHeadLight,
} from '../../../photonics-dmx/tests/helpers/testFixtures'

jest.mock('./MovingHeadCalibrationWizard', () => ({
  __esModule: true,
  default: () => null,
}))

import LightChannelsConfig from './LightChannelsConfig'

/** An RGB template whose channels sit at master + 1, 2, 3. */
function template(overrides: Omit<Partial<RgbFixture>, 'id'> = {}): SavedFixture {
  return {
    id: 't1',
    position: 0,
    fixture: FixtureTypes.RGB,
    label: 'PAR',
    name: 'PAR',
    isStrobeEnabled: false,
    group: '',
    universe: 1,
    channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 },
    ...overrides,
  }
}

function light(overrides: Partial<RgbLight> = {}): RgbLight {
  return {
    id: 'l1',
    fixtureId: 't1',
    position: 1,
    fixture: FixtureTypes.RGB,
    label: 'PAR',
    name: 'PAR',
    isStrobeEnabled: false,
    group: 'front',
    universe: 1,
    mount: 'floor',
    channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 },
    ...overrides,
  }
}

const lightingConfig: LightingConfiguration = {
  numLights: 1,
  lightLayout: { id: 'two-rows', label: 'Two Rows' },
  strobeType: ConfigStrobeType.AllCapable,
  frontLights: [],
  backLights: [],
  strobeLights: [],
}

type OnLightChange = (updatedLight: DmxLight) => void

function renderCard(
  opts: {
    light?: DmxLight
    templates?: SavedFixture[]
    rigId?: string
    strobeType?: ConfigStrobeType
    strobeLights?: DmxLight[]
  } = {},
) {
  const onChange = jest.fn<OnLightChange>()
  const view = render(
    <LightChannelsConfig
      light={opts.light ?? light()}
      onChange={onChange}
      onClick={() => {}}
      isHighlighted={false}
      myLights={opts.templates ?? [template()]}
      rigId={opts.rigId}
      lightingConfig={{
        ...lightingConfig,
        strobeType: opts.strobeType ?? lightingConfig.strobeType,
        strobeLights: opts.strobeLights ?? lightingConfig.strobeLights,
      }}
    />,
  )
  return { ...view, onChange }
}

/** Only the master dimmer is editable, the derived channels render as text. */
function masterDimmerInput(): HTMLInputElement {
  const el = document.querySelector('input[type="number"]')
  if (!el) throw new Error('no master dimmer input')
  return el as HTMLInputElement
}

/** Types a master dimmer and leaves the box, which is when the card is told about it. */
function commitMasterDimmer(value: string): void {
  fireEvent.change(masterDimmerInput(), { target: { value } })
  fireEvent.blur(masterDimmerInput())
}

const lastLight = (onChange: jest.Mock<OnLightChange>): DmxLight =>
  onChange.mock.calls[onChange.mock.calls.length - 1][0]

beforeEach(() => {
  jest.clearAllMocks()
})
afterEach(() => cleanup())

describe('LightChannelsConfig rendering', () => {
  it('shows the channels derived from the light master dimmer', () => {
    renderCard({ light: light({ channels: { ...light().channels, masterDimmer: 10 } }) })

    expect(masterDimmerInput().value).toBe('10')
    // red/green/blue keep the template's offsets of +1/+2/+3.
    expect(screen.getByText('11')).toBeInTheDocument()
    expect(screen.getByText('12')).toBeInTheDocument()
    expect(screen.getByText('13')).toBeInTheDocument()
  })

  it('shows the channels its template has at 0 as not used', () => {
    const fixedOff: ExtraChannel[] = [{ type: 'fixed', channel: 0, value: 40 }]
    renderCard({
      templates: [
        template({
          channels: { masterDimmer: 1, red: 2, green: 0, blue: 4 },
          extraChannels: fixedOff,
        }),
      ],
      light: light({
        channels: { masterDimmer: 10, red: 11, green: 0, blue: 13 },
        extraChannels: fixedOff,
      }),
    })

    expect(screen.getAllByText('Not used')).toHaveLength(2)
    expect(screen.queryByText('0')).toBeNull()
  })

  it('renders no channel list when the light names a template that is gone', () => {
    renderCard({ light: light({ fixtureId: 'missing' }) })

    expect(document.querySelector('input[type="number"]')).toBeNull()
  })
})

describe('LightChannelsConfig master dimmer', () => {
  it('re-derives every channel from the template offsets and hands back the whole light', () => {
    const { onChange } = renderCard()

    commitMasterDimmer('100')

    expect(onChange).toHaveBeenCalledTimes(1)
    expect(lastLight(onChange).channels).toEqual({
      masterDimmer: 100,
      red: 101,
      green: 102,
      blue: 103,
    })
  })

  it('preserves the fields it does not own', () => {
    const { onChange } = renderCard({ light: light({ group: 'back', position: 4 }) })

    commitMasterDimmer('50')

    const updated = lastLight(onChange)
    expect(updated.id).toBe('l1')
    expect(updated.fixtureId).toBe('t1')
    expect(updated.group).toBe('back')
    expect(updated.position).toBe(4)
  })

  it('caps a master dimmer that would push the fixture past the universe', () => {
    const { onChange } = renderCard()

    commitMasterDimmer(String(DMX_CHANNEL_MAX))

    // The RGB template spans 4 channels, so the highest master that still fits is 512 - 3.
    expect(lastLight(onChange).channels.masterDimmer).toBe(DMX_CHANNEL_MAX - 3)
  })

  it('explains the cap rather than applying it silently', () => {
    renderCard()

    commitMasterDimmer('999')

    expect(screen.getByText(/Capped at 509/)).toBeInTheDocument()
    expect(screen.getByText(/4 channels fit/)).toBeInTheDocument()
  })

  it('shows the capped master when the light already sits at the cap', () => {
    renderCard({
      light: light({ channels: { ...light().channels, masterDimmer: DMX_CHANNEL_MAX - 3 } }),
    })

    commitMasterDimmer('999')

    expect(masterDimmerInput().value).toBe(String(DMX_CHANNEL_MAX - 3))
    expect(screen.getByText(/Capped at 509/)).toBeInTheDocument()
  })

  it('drops the notice once a value inside the universe is entered', () => {
    renderCard()

    commitMasterDimmer('999')
    expect(screen.queryByText(/Capped at/)).toBeInTheDocument()

    commitMasterDimmer('10')
    expect(screen.queryByText(/Capped at/)).toBeNull()
  })

  it('changes nothing until the box is left', () => {
    const { onChange } = renderCard()

    fireEvent.change(masterDimmerInput(), { target: { value: '100' } })

    expect(onChange).not.toHaveBeenCalled()
  })

  it('keeps the master dimmer when the box is cleared', () => {
    const { onChange } = renderCard({
      light: light({ channels: { ...light().channels, masterDimmer: 10 } }),
    })

    fireEvent.change(masterDimmerInput(), { target: { value: '' } })
    fireEvent.blur(masterDimmerInput())

    expect(onChange).not.toHaveBeenCalled()
    expect(masterDimmerInput().value).toBe('10')
  })

  it('takes a master dimmer typed into a cleared box one digit at a time', () => {
    const { onChange } = renderCard()
    const box = masterDimmerInput()

    fireEvent.change(box, { target: { value: '' } })
    for (const key of '20') {
      fireEvent.change(box, { target: { value: box.value + key } })
    }
    fireEvent.blur(box)

    expect(lastLight(onChange).channels.masterDimmer).toBe(20)
  })

  it('shows a light with no address as an empty box and takes 1 typed into it', () => {
    const { onChange } = renderCard({
      light: light({ channels: { masterDimmer: 0, red: 0, green: 0, blue: 0 } }),
    })

    expect(masterDimmerInput().value).toBe('')
    commitMasterDimmer('1')

    expect(onChange).toHaveBeenCalledTimes(1)
    expect(lastLight(onChange).channels).toEqual({ masterDimmer: 1, red: 2, green: 3, blue: 4 })
  })

  it('does not carry the notice onto a different light', () => {
    const { rerender } = renderCard()
    commitMasterDimmer('999')
    expect(screen.queryByText(/Capped at/)).toBeInTheDocument()

    rerender(
      <LightChannelsConfig
        light={light({ id: 'l2' })}
        onChange={jest.fn()}
        onClick={() => {}}
        isHighlighted={false}
        myLights={[template()]}
        lightingConfig={lightingConfig}
      />,
    )

    expect(screen.queryByText(/Capped at/)).toBeNull()
  })
})

describe('LightChannelsConfig extra channels', () => {
  const withWhite: ExtraChannel[] = [{ type: 'white', channel: 5 }]

  it('derives an extra channel from the same master offset', () => {
    const { onChange } = renderCard({
      templates: [template({ extraChannels: withWhite })],
      light: light({ extraChannels: withWhite }),
    })

    commitMasterDimmer('100')

    // white sat at master + 4 on the template, so it follows the move.
    expect(lastLight(onChange).extraChannels).toEqual([{ type: 'white', channel: 104 }])
  })

  /**
   * The update spreads the rig light, which carries its own extraChannels, so a template that no
   * longer has any has to delete the key rather than leave the stale one in place.
   */
  it('drops the key when the template has no extra channels', () => {
    const { onChange } = renderCard({
      templates: [template()],
      light: light({ extraChannels: withWhite }),
    })

    commitMasterDimmer('100')

    expect('extraChannels' in lastLight(onChange)).toBe(false)
  })
})

describe('LightChannelsConfig fixture config fields', () => {
  /** A moving head, whose config carries the numeric pan and tilt fields. */
  const movingHead = (): DmxLight =>
    rgbMovingHeadLight({ config: normalizeFixtureConfig({ panRangeDeg: 540 }) })

  const templates = (): SavedFixture[] => [{ ...rgbMovingHeadFixture(), id: 'test-fixture-1' }]

  const panField = (): HTMLInputElement => screen.getByLabelText('panRangeDeg') as HTMLInputElement

  it('keeps the stored value when the field is cleared', () => {
    const { onChange } = renderCard({ light: movingHead(), templates: templates() })
    const field = panField()

    fireEvent.change(field, { target: { value: '' } })
    fireEvent.blur(field)

    expect(onChange).not.toHaveBeenCalled()
    expect(field.value).toBe('540')
  })

  it('accepts a value whose first digit is below the floor', () => {
    const { onChange } = renderCard({ light: movingHead(), templates: templates() })
    const field = panField()

    fireEvent.change(field, { target: { value: '2' } })
    fireEvent.change(field, { target: { value: '20' } })
    fireEvent.blur(field)

    expect(lastLight(onChange).config?.panRangeDeg).toBe(20)
  })

  it('keeps the stored value when the entry is not a number', () => {
    const { onChange } = renderCard({ light: movingHead(), templates: templates() })
    const field = panField()

    fireEvent.change(field, { target: { value: 'abc' } })
    fireEvent.blur(field)

    expect(onChange).not.toHaveBeenCalled()
  })
})

describe('LightChannelsConfig calibration', () => {
  const templates = (): SavedFixture[] => [{ ...rgbMovingHeadFixture(), id: 'test-fixture-1' }]
  const calibrate = (): HTMLElement => screen.getByRole('button', { name: 'Calibrate (live DMX)' })

  it('offers calibration for a moving head with pan and tilt channels', () => {
    renderCard({ light: rgbMovingHeadLight(), templates: templates(), rigId: 'rig-1' })

    expect(calibrate()).toBeEnabled()
  })

  const head = rgbMovingHeadLight()
  const unsetting = (unset: Partial<RgbMovingHeadLight['channels']>): RgbMovingHeadLight => ({
    ...head,
    channels: { ...head.channels, ...unset },
  })

  it.each<[string, DmxLight]>([
    ['whose pan has no DMX channel', unsetting({ pan: 0 })],
    ['whose tilt has no DMX channel', unsetting({ tilt: 0 })],
    [
      'that is unplaced',
      { ...unsetting({ red: 0, green: 0, blue: 0, pan: 0, tilt: 0 }), unplaced: true },
    ],
  ])('holds calibration for a moving head %s', (_, movingHead) => {
    renderCard({ light: movingHead, templates: templates(), rigId: 'rig-1' })

    expect(calibrate()).toBeDisabled()
    expect(screen.getByText('Calibration needs a DMX channel for Pan and Tilt.')).toBeTruthy()
  })
})

describe('LightChannelsConfig strobe speed values', () => {
  const strobeLight = (): RgbLight =>
    light({ isStrobeEnabled: true, channels: { ...light().channels, strobeChannel: 5 } })
  const strobeTemplate = (): SavedFixture =>
    template({ channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, strobeChannel: 5 } })
  const slowBox = (): HTMLInputElement => screen.getByLabelText<HTMLInputElement>('Strobe Slow:')

  it('names each speed box by its label', () => {
    renderCard({ light: strobeLight(), templates: [strobeTemplate()] })

    for (const label of ['Strobe Slow', 'Strobe Medium', 'Strobe Fast', 'Strobe Fastest']) {
      expect(screen.getByLabelText(`${label}:`)).toHaveValue(
        { 'Strobe Slow': 64, 'Strobe Medium': 128, 'Strobe Fast': 192, 'Strobe Fastest': 255 }[
          label
        ],
      )
    }
  })

  it('stores nothing while a speed box is emptied, and shows the stored value when left empty', () => {
    const { onChange } = renderCard({ light: strobeLight(), templates: [strobeTemplate()] })

    fireEvent.change(slowBox(), { target: { value: '' } })
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.blur(slowBox())

    expect(onChange).not.toHaveBeenCalled()
    expect(slowBox().value).toBe('64')
  })

  it('stores a typed speed once the box is left', () => {
    const { onChange } = renderCard({ light: strobeLight(), templates: [strobeTemplate()] })

    fireEvent.change(slowBox(), { target: { value: '90' } })
    fireEvent.blur(slowBox())

    expect(lastLight(onChange).strobeValues?.slow).toBe(90)
  })

  it('shows the speeds on an RGB light in the Dedicated strobe row', () => {
    const rowPar = { ...strobeLight(), id: 'row-par', group: 'strobe', isStrobeEnabled: false }
    renderCard({
      light: rowPar,
      templates: [strobeTemplate()],
      strobeType: ConfigStrobeType.Dedicated,
      strobeLights: [rowPar],
    })

    expect(slowBox()).toHaveValue(64)
  })

  it.each([ConfigStrobeType.None, ConfigStrobeType.Dedicated])(
    'hides the speeds on a marked front light in a %s rig, whose channel never chops',
    (strobeType) => {
      renderCard({ light: strobeLight(), templates: [strobeTemplate()], strobeType })

      expect(screen.queryByLabelText('Strobe Slow:')).toBeNull()
    },
  )

  it('hides the speeds on a light whose strobe channel has no address', () => {
    const unassigned = light({
      isStrobeEnabled: true,
      channels: { ...light().channels, strobeChannel: 0 },
    })
    renderCard({ light: unassigned, templates: [strobeTemplate()] })

    expect(screen.queryByLabelText('Strobe Slow:')).toBeNull()
  })

  it("shows the template's speeds on a light that sets none", () => {
    const values = { slow: 40, medium: 80, fast: 120, fastest: 160 }
    renderCard({ light: strobeLight(), templates: [{ ...strobeTemplate(), strobeValues: values }] })

    expect(slowBox()).toHaveValue(40)
    expect(screen.getByLabelText('Strobe Fastest:')).toHaveValue(160)
  })

  it("stores a typed speed with the template's other speeds", () => {
    const values = { slow: 40, medium: 80, fast: 120, fastest: 160 }
    const { onChange } = renderCard({
      light: strobeLight(),
      templates: [{ ...strobeTemplate(), strobeValues: values }],
    })

    fireEvent.change(slowBox(), { target: { value: '90' } })
    fireEvent.blur(slowBox())

    expect(lastLight(onChange).strobeValues).toEqual({ ...values, slow: 90 })
  })

  it("puts a light with its own speeds back on the template's", () => {
    const own = { slow: 11, medium: 22, fast: 33, fastest: 44 }
    const { onChange } = renderCard({
      light: { ...strobeLight(), strobeValues: own },
      templates: [strobeTemplate()],
    })

    fireEvent.click(screen.getByRole('button', { name: "Use the template's values" }))

    expect(lastLight(onChange)).not.toHaveProperty('strobeValues')
    expect(lastLight(onChange).channels).toEqual(strobeLight().channels)
  })

  it("offers no reset on a light that follows its template's speeds", () => {
    renderCard({ light: strobeLight(), templates: [strobeTemplate()] })

    expect(screen.queryByRole('button', { name: "Use the template's values" })).toBeNull()
  })

  it("shows the light's own speeds over the template's", () => {
    const own = { slow: 11, medium: 22, fast: 33, fastest: 44 }
    renderCard({
      light: { ...strobeLight(), strobeValues: own },
      templates: [{ ...strobeTemplate(), strobeValues: { ...own, slow: 40 } }],
    })

    expect(slowBox()).toHaveValue(11)
  })
})

describe('LightChannelsConfig "Use as strobe"', () => {
  const strobeOption = (): HTMLInputElement | null =>
    screen.queryByLabelText<HTMLInputElement>('Use as strobe')
  const physicalStrobe: DmxLight = {
    id: 's1',
    fixtureId: 'st',
    position: 1,
    fixture: FixtureTypes.STROBE,
    label: 'Strobe',
    name: 'Strobe',
    isStrobeEnabled: false,
    group: 'strobe',
    universe: 1,
    mount: 'floor',
    channels: { masterDimmer: 1, strobeChannel: 2 },
  }
  const physicalTemplate: SavedFixture = {
    id: 'st',
    position: 0,
    fixture: FixtureTypes.STROBE,
    label: 'Strobe',
    name: 'Strobe',
    isStrobeEnabled: false,
    group: '',
    universe: 1,
    channels: { masterDimmer: 1, strobeChannel: 2 },
  }

  it('offers the option on an RGB par in a Strobe Enabled Lights rig', () => {
    renderCard({ strobeType: ConfigStrobeType.AllCapable })

    expect(strobeOption()).toBeInTheDocument()
  })

  it('offers the option on a moving head in a Strobe Enabled Lights rig', () => {
    renderCard({
      light: rgbMovingHeadLight(),
      templates: [{ ...rgbMovingHeadFixture(), id: 'test-fixture-1' }],
      strobeType: ConfigStrobeType.AllCapable,
    })

    expect(strobeOption()).toBeInTheDocument()
  })

  it.each([ConfigStrobeType.None, ConfigStrobeType.Dedicated])(
    'hides the option on an RGB par in a %s rig',
    (strobeType) => {
      renderCard({ strobeType })

      expect(strobeOption()).toBeNull()
    },
  )

  it('hides the option on a physical strobe fixture, which is a strobe', () => {
    renderCard({
      light: physicalStrobe,
      templates: [physicalTemplate],
      strobeType: ConfigStrobeType.AllCapable,
    })

    expect(strobeOption()).toBeNull()
  })

  it('shows the stored mark again when the rig returns to Strobe Enabled Lights', () => {
    const marked = light({ isStrobeEnabled: true })
    const { onChange, unmount } = renderCard({
      light: marked,
      strobeType: ConfigStrobeType.Dedicated,
    })
    expect(strobeOption()).toBeNull()
    unmount()

    renderCard({ light: marked, strobeType: ConfigStrobeType.AllCapable })

    expect(strobeOption()?.checked).toBe(true)
    expect(onChange).not.toHaveBeenCalled()
  })

  describe('on a light in the Dedicated strobe row', () => {
    const rowPar = light({ id: 'row-par', group: 'strobe', isStrobeEnabled: false })

    it('hides the option, since placement makes the light a strobe', () => {
      renderCard({
        light: rowPar,
        strobeType: ConfigStrobeType.Dedicated,
        strobeLights: [rowPar],
      })

      expect(strobeOption()).toBeNull()
    })

    it('shows the light as a strobe', () => {
      renderCard({
        light: rowPar,
        strobeType: ConfigStrobeType.Dedicated,
        strobeLights: [rowPar],
      })

      expect(screen.getByRole('img', { name: 'Strobe' })).toBeInTheDocument()
    })

    it('shows the same par in a front row as a light', () => {
      const frontPar = light({ isStrobeEnabled: true })
      renderCard({ light: frontPar, strobeType: ConfigStrobeType.Dedicated })

      expect(screen.getByRole('img', { name: 'Light' })).toBeInTheDocument()
      expect(screen.queryByRole('img', { name: 'Strobe' })).toBeNull()
    })
  })
})

describe('LightChannelsConfig on a custom light', () => {
  const rows: ExtraChannel[] = [
    { type: 'red', channel: 1 },
    { type: 'green', channel: 2 },
    { type: 'dimmer', channel: 4 },
  ]
  const customTemplate: SavedFixture = {
    ...customFixture({ name: 'PAR', label: 'PAR', extraChannels: rows }),
    id: 't1',
  }
  const placed = customLight({
    id: 'l1',
    fixtureId: 't1',
    extraChannels: [
      { type: 'red', channel: 10 },
      { type: 'green', channel: 11 },
      { type: 'dimmer', channel: 13 },
    ],
  })

  it('offers its first channel as the address', () => {
    renderCard({ light: placed, templates: [customTemplate] })

    expect(masterDimmerInput().value).toBe('10')
    expect(screen.getByText('Red (address):')).toBeInTheDocument()
    expect(screen.getByText('11')).toBeInTheDocument()
    expect(screen.getByText('13')).toBeInTheDocument()
  })

  it('re-derives every channel from a new address', () => {
    const { onChange } = renderCard({ light: placed, templates: [customTemplate] })

    commitMasterDimmer('100')

    expect(lastLight(onChange).extraChannels).toEqual([
      { type: 'red', channel: 100 },
      { type: 'green', channel: 101 },
      { type: 'dimmer', channel: 103 },
    ])
    expect(lastLight(onChange).channels).toEqual({})
  })

  it('takes 1 as the address of a light with none', () => {
    const unaddressed = customLight({
      id: 'l1',
      fixtureId: 't1',
      extraChannels: [
        { type: 'red', channel: 0 },
        { type: 'green', channel: 0 },
        { type: 'dimmer', channel: 0 },
      ],
    })
    const { onChange } = renderCard({ light: unaddressed, templates: [customTemplate] })

    expect(masterDimmerInput().value).toBe('')
    commitMasterDimmer('1')

    expect(lastLight(onChange).extraChannels).toEqual(rows)
  })
})
