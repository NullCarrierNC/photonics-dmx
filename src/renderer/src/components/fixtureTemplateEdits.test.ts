import { describe, expect, it } from '@jest/globals'
import {
  anchorChannel,
  DEFAULT_MOVING_HEAD_FIXTURE_CONFIG,
  DEFAULT_STROBE_CHANNEL_VALUES,
  FixtureTypes,
} from '../../../photonics-dmx/types'
import {
  customFixture,
  rgbFixture,
  rgbMovingHeadFixture,
  singleChannelFixture,
  strobeFixture,
} from '../../../photonics-dmx/tests/helpers/testFixtures'
import { withChannelNumber, withFixtureType, withStrobeChannelOption } from './fixtureTemplateEdits'

describe('withChannelNumber', () => {
  it('sets a channel the fixture type has', () => {
    expect(withChannelNumber(rgbFixture(), 'green', 9).channels).toEqual({
      masterDimmer: 4,
      red: 1,
      green: 9,
      blue: 3,
    })
  })

  it('leaves the fixture as it is for a channel its type does not have', () => {
    expect(withChannelNumber(strobeFixture(), 'red', 9)).toEqual(strobeFixture())
  })

  it('sets pan and a colour channel on a moving head', () => {
    const edited = withChannelNumber(
      withChannelNumber(rgbMovingHeadFixture(), 'pan', 11),
      'blue',
      12,
    )
    expect(edited.channels).toEqual({
      masterDimmer: 4,
      red: 1,
      green: 2,
      blue: 12,
      pan: 11,
      tilt: 6,
    })
  })

  it('sets the strobe channel of a dedicated strobe', () => {
    expect(withChannelNumber(strobeFixture(), 'strobeChannel', 7).channels).toEqual({
      masterDimmer: 1,
      strobeChannel: 7,
    })
  })

  it('sets the master dimmer of a single channel light and nothing else', () => {
    expect(withChannelNumber(singleChannelFixture(), 'masterDimmer', 7).channels).toEqual({
      masterDimmer: 7,
    })
    expect(withChannelNumber(singleChannelFixture(), 'strobeChannel', 7)).toEqual(
      singleChannelFixture(),
    )
  })

  it('adds no strobe channel to an RGB fixture without the option', () => {
    expect(withChannelNumber(rgbFixture(), 'strobeChannel', 7)).toEqual(rgbFixture())
  })
})

describe('withStrobeChannelOption', () => {
  it('adds an unassigned strobe channel and default speeds to an RGB fixture', () => {
    const next = withStrobeChannelOption(rgbFixture(), true)

    expect(next.channels).toEqual({ masterDimmer: 4, red: 1, green: 2, blue: 3, strobeChannel: 0 })
    expect(next.strobeValues).toEqual(DEFAULT_STROBE_CHANNEL_VALUES)
  })

  it('removes the strobe channel and its speeds from a moving head', () => {
    const fixture = rgbMovingHeadFixture({
      channels: { masterDimmer: 4, red: 1, green: 2, blue: 3, pan: 5, tilt: 6, strobeChannel: 7 },
      strobeValues: { slow: 1, medium: 2, fast: 3, fastest: 4 },
    })
    const next = withStrobeChannelOption(fixture, false)

    expect(next.channels).toEqual({ masterDimmer: 4, red: 1, green: 2, blue: 3, pan: 5, tilt: 6 })
    expect(next.strobeValues).toBeUndefined()
  })

  it('leaves a dedicated strobe as it is', () => {
    const fixture = strobeFixture()
    expect(withStrobeChannelOption(fixture, false)).toBe(fixture)
  })

  it('leaves a single channel light as it is', () => {
    const fixture = singleChannelFixture()
    expect(withStrobeChannelOption(fixture, true)).toBe(fixture)
  })
})

describe('withFixtureType', () => {
  it('carries a strobe channel and its speeds from RGB to a moving head', () => {
    const strobeValues = { slow: 1, medium: 2, fast: 3, fastest: 4 }
    const next = withFixtureType(
      rgbFixture({
        channels: { masterDimmer: 4, red: 1, green: 2, blue: 3, strobeChannel: 7 },
        strobeValues,
      }),
      FixtureTypes.RGBMH,
    )

    expect(next).toMatchObject({
      fixture: FixtureTypes.RGBMH,
      channels: { masterDimmer: 0, red: 0, green: 0, blue: 0, pan: 0, tilt: 0, strobeChannel: 7 },
      config: DEFAULT_MOVING_HEAD_FIXTURE_CONFIG,
      strobeValues,
    })
  })

  it.each([
    [FixtureTypes.STROBE, { masterDimmer: 0, strobeChannel: 0 }],
    [FixtureTypes.SINGLE, { masterDimmer: 0 }],
  ])(
    'keeps only dimmer and fixed channels and drops the colour trim and strobe on %s',
    (fixtureType, channels) => {
      const next = withFixtureType(
        rgbFixture({
          channels: { masterDimmer: 4, red: 1, green: 2, blue: 3, strobeChannel: 5 },
          strobeValues: { slow: 1, medium: 2, fast: 3, fastest: 4 },
          extraChannels: [
            { type: 'amber', channel: 8 },
            { type: 'fixed', channel: 9, value: 20 },
            { type: 'dimmer', channel: 10 },
          ],
          brightnessScaling: { red: 80 },
        }),
        fixtureType,
      )

      expect(next.fixture).toBe(fixtureType)
      expect(next.channels).toEqual(channels)
      expect(next.extraChannels).toEqual([
        { type: 'fixed', channel: 9, value: 20 },
        { type: 'dimmer', channel: 10 },
      ])
      expect(next).not.toHaveProperty('brightnessScaling')
      expect(next.strobeValues).toBeUndefined()
    },
  )

  it('starts an RGB fixture from a single channel light with the RGB layout', () => {
    const next = withFixtureType(
      singleChannelFixture({ extraChannels: [{ type: 'dimmer', channel: 2 }] }),
      FixtureTypes.RGB,
    )

    expect(next.fixture).toBe(FixtureTypes.RGB)
    expect(next.channels).toEqual({ masterDimmer: 0, red: 0, green: 0, blue: 0 })
    expect(next.extraChannels).toEqual([{ type: 'dimmer', channel: 2 }])
    expect(next.strobeValues).toBeUndefined()
  })

  it('starts an RGB fixture from a dedicated strobe with no strobe channel', () => {
    const next = withFixtureType(strobeFixture(), FixtureTypes.RGB)

    expect(next.channels).toEqual({ masterDimmer: 0, red: 0, green: 0, blue: 0 })
    expect(next.config).toBeUndefined()
  })
})

describe('withFixtureType to a custom light', () => {
  it('turns the channels in use into added channels, the master dimmer first', () => {
    const next = withFixtureType(
      rgbFixture({
        channels: { masterDimmer: 4, red: 1, green: 0, blue: 3 },
        brightnessScaling: { red: 80 },
        extraChannels: [{ type: 'white', channel: 5 }],
      }),
      FixtureTypes.CUSTOM,
    )

    expect(next.fixture).toBe(FixtureTypes.CUSTOM)
    expect(next.channels).toEqual({})
    expect(next.extraChannels).toEqual([
      { type: 'dimmer', channel: 4 },
      { type: 'red', channel: 1, scale: 80 },
      { type: 'blue', channel: 3 },
      { type: 'white', channel: 5 },
    ])
    expect(next.brightnessScaling).toBeUndefined()
  })

  it('keeps the address its rig lights are placed by', () => {
    const before = rgbFixture()

    expect(anchorChannel(withFixtureType(before, FixtureTypes.CUSTOM))).toBe(anchorChannel(before))
  })

  it('has no channels from a fixture with none set', () => {
    const next = withFixtureType(
      rgbFixture({ channels: { masterDimmer: 0, red: 0, green: 0, blue: 0 } }),
      FixtureTypes.CUSTOM,
    )

    expect('extraChannels' in next).toBe(false)
  })

  it('drops the moving head config, which a custom light has no use for', () => {
    expect(withFixtureType(rgbMovingHeadFixture(), FixtureTypes.CUSTOM).config).toBeUndefined()
  })

  it('leads with the dimmer channel of an ordinary RGB fixture', () => {
    const next = withFixtureType(
      rgbFixture({ channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 } }),
      FixtureTypes.CUSTOM,
    )

    expect(next.extraChannels).toEqual([
      { type: 'dimmer', channel: 1 },
      { type: 'red', channel: 2 },
      { type: 'green', channel: 3 },
      { type: 'blue', channel: 4 },
    ])
  })

  describe('from a fixture with no dimmer of its own', () => {
    it('adds no dimmer channel and leads with the colour on the master address', () => {
      const next = withFixtureType(
        rgbFixture({
          channels: { masterDimmer: 1, red: 1, green: 2, blue: 3 },
          brightnessScaling: { red: 80, blue: 60 },
        }),
        FixtureTypes.CUSTOM,
      )

      expect(next.extraChannels).toEqual([
        { type: 'red', channel: 1, scale: 80 },
        { type: 'green', channel: 2 },
        { type: 'blue', channel: 3, scale: 60 },
      ])
      expect(anchorChannel(next)).toBe(1)
    })

    it('leads with the colour on the master address ahead of the others', () => {
      const next = withFixtureType(
        rgbFixture({ channels: { masterDimmer: 3, red: 1, green: 2, blue: 3 } }),
        FixtureTypes.CUSTOM,
      )

      expect(next.extraChannels?.map((row) => row.type)).toEqual(['blue', 'red', 'green'])
      expect(anchorChannel(next)).toBe(3)
    })

    it('leads with an added fixed channel on the master address', () => {
      const next = withFixtureType(
        rgbFixture({
          channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 },
          extraChannels: [
            { type: 'white', channel: 5 },
            { type: 'fixed', channel: 1, value: 200 },
          ],
        }),
        FixtureTypes.CUSTOM,
      )

      expect(next.extraChannels).toEqual([
        { type: 'fixed', channel: 1, value: 200 },
        { type: 'red', channel: 2 },
        { type: 'green', channel: 3 },
        { type: 'blue', channel: 4 },
        { type: 'white', channel: 5 },
      ])
      expect(anchorChannel(next)).toBe(1)
    })

    it('leads with the strobe speed channel on the master address and keeps its speeds', () => {
      const speeds = { slow: 1, medium: 2, fast: 3, fastest: 4 }
      const next = withFixtureType(
        rgbFixture({
          channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, strobeChannel: 1 },
          strobeValues: speeds,
        }),
        FixtureTypes.CUSTOM,
      )

      expect(next.extraChannels).toEqual([
        { type: 'strobe', channel: 1 },
        { type: 'red', channel: 2 },
        { type: 'green', channel: 3 },
        { type: 'blue', channel: 4 },
      ])
      expect(anchorChannel(next)).toBe(1)
      expect(next.strobeValues).toEqual(speeds)
    })

    it('keeps the dimmer channel when no channel it carries holds the master address', () => {
      const next = withFixtureType(
        rgbMovingHeadFixture({
          channels: { masterDimmer: 5, red: 1, green: 2, blue: 3, pan: 5, tilt: 6 },
        }),
        FixtureTypes.CUSTOM,
      )

      expect(next.extraChannels?.[0]).toEqual({ type: 'dimmer', channel: 5 })
    })
  })

  it('goes back to an RGB fixture with its channels at 0 and its added channels kept', () => {
    const custom = customFixture({ extraChannels: [{ type: 'red', channel: 1 }] })
    const next = withFixtureType(custom, FixtureTypes.RGB)

    expect(next.channels).toEqual({ masterDimmer: 0, red: 0, green: 0, blue: 0 })
    expect(next.extraChannels).toEqual([{ type: 'red', channel: 1 }])
  })
})

describe('withFixtureType and the strobe speed channel of a custom light', () => {
  it('takes the hardware strobe channel and its speeds as an added channel', () => {
    const speeds = { slow: 1, medium: 2, fast: 3, fastest: 4 }
    const next = withFixtureType(
      rgbFixture({
        channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, strobeChannel: 5 },
        strobeValues: speeds,
      }),
      FixtureTypes.CUSTOM,
    )

    expect(next.extraChannels?.at(-1)).toEqual({ type: 'strobe', channel: 5 })
    expect(next.strobeValues).toEqual(speeds)
  })

  it('takes the strobe channel of a dedicated strobe', () => {
    const next = withFixtureType(strobeFixture(), FixtureTypes.CUSTOM)

    expect(next.extraChannels).toEqual([
      { type: 'dimmer', channel: 1 },
      { type: 'strobe', channel: 2 },
    ])
  })

  it('leaves it behind on the way to another fixture type', () => {
    const custom = customFixture({
      extraChannels: [
        { type: 'red', channel: 1 },
        { type: 'strobe', channel: 2 },
      ],
    })

    expect(withFixtureType(custom, FixtureTypes.RGB).extraChannels).toEqual([
      { type: 'red', channel: 1 },
    ])
  })
})
