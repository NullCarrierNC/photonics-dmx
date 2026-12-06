import { describe, expect, it } from '@jest/globals'
import {
  LightTypes,
  ConfigStrobeType,
  type LightingConfiguration,
} from '../../../photonics-dmx/types'
import {
  customFixture,
  rgbFixture,
  rgbLight,
  strobeFixture,
  strobeLight,
} from '../../../photonics-dmx/tests/helpers/testFixtures'
import {
  BASE_CHANNEL_ORDER,
  channelNumberText,
  extraChannelDisplayLabel,
  findDuplicateChannelNumbers,
  findSharedChannelNumbers,
  findSharedChannelNumbersInConfig,
  fixturesForChannelOccupancyCheck,
  sortBaseChannelEntries,
} from './lightChannelDisplay'

describe('sortBaseChannelEntries', () => {
  it('orders base channels by the canonical order, unknown keys last alphabetically', () => {
    const entries: Array<[string, number]> = [
      ['blue', 4],
      ['masterDimmer', 1],
      ['zeta', 9],
      ['red', 2],
      ['alpha', 8],
    ]
    expect(sortBaseChannelEntries(entries).map(([k]) => k)).toEqual([
      'masterDimmer',
      'red',
      'blue',
      'alpha',
      'zeta',
    ])
  })

  it('sorts every built-in fixture type into a prefix of the base channel order', () => {
    for (const tpl of LightTypes) {
      const keys = sortBaseChannelEntries(Object.entries(tpl.channels)).map(([k]) => k)
      const expected = BASE_CHANNEL_ORDER.filter((name) => name in tpl.channels)
      expect(keys).toEqual(expected)
    }
  })
})

describe('extraChannelDisplayLabel', () => {
  const RGB = { masterDimmer: 1, red: 2, green: 3, blue: 4 }

  it('numbers a red added to an RGB fixture as "Red 2" (base channel counts)', () => {
    const f = rgbFixture({ channels: RGB, extraChannels: [{ type: 'red', channel: 5 }] })
    expect(extraChannelDisplayLabel(f, 0)).toBe('Red 2')
  })

  it('omits the suffix for the only channel of a type', () => {
    const f = rgbFixture({ channels: RGB, extraChannels: [{ type: 'amber', channel: 5 }] })
    expect(extraChannelDisplayLabel(f, 0)).toBe('Amber')
  })

  it('numbers a second amber as "Amber 2"', () => {
    const f = rgbFixture({
      channels: RGB,
      extraChannels: [
        { type: 'amber', channel: 5 },
        { type: 'amber', channel: 6 },
      ],
    })
    expect(extraChannelDisplayLabel(f, 0)).toBe('Amber')
    expect(extraChannelDisplayLabel(f, 1)).toBe('Amber 2')
  })

  it('labels fixed rows "Fixed value" and numbers them among themselves', () => {
    const f = rgbFixture({
      channels: RGB,
      extraChannels: [
        { type: 'fixed', channel: 5, value: 1 },
        { type: 'fixed', channel: 6, value: 2 },
      ],
    })
    expect(extraChannelDisplayLabel(f, 0)).toBe('Fixed value')
    expect(extraChannelDisplayLabel(f, 1)).toBe('Fixed value 2')
  })

  it('labels dimmer rows "Dimmer", numbered apart from the master dimmer', () => {
    const f = rgbFixture({
      channels: RGB,
      extraChannels: [
        { type: 'dimmer', channel: 5 },
        { type: 'amber', channel: 6 },
        { type: 'dimmer', channel: 7 },
      ],
    })
    expect(extraChannelDisplayLabel(f, 0)).toBe('Dimmer')
    expect(extraChannelDisplayLabel(f, 2)).toBe('Dimmer 2')
  })
})

describe('channelNumberText', () => {
  it('shows a channel by its number and one at 0 as not used', () => {
    expect(channelNumberText(7)).toBe('7')
    expect(channelNumberText(0)).toBe('Not used')
  })
})

describe('findDuplicateChannelNumbers', () => {
  it('finds numbers used more than once across base and extras, ignoring zeros', () => {
    const f = rgbFixture({
      channels: { masterDimmer: 1, red: 2, green: 3, blue: 5 },
      extraChannels: [
        { type: 'amber', channel: 5 }, // collides with blue
        { type: 'white', channel: 0 }, // ignored
        { type: 'uv', channel: 2 }, // collides with red
      ],
    })
    expect(findDuplicateChannelNumbers(f)).toEqual([2, 5])
  })

  it('is empty when all channel numbers are distinct', () => {
    const f = rgbFixture({ channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 } })
    expect(findDuplicateChannelNumbers(f)).toEqual([])
  })

  it('is empty for a par with no dimmer, whose master sits on its red channel', () => {
    const par = rgbFixture({ channels: { masterDimmer: 1, red: 1, green: 2, blue: 3 } })
    expect(findDuplicateChannelNumbers(par)).toEqual([])
  })

  it('is empty for an added dimmer channel or the strobe channel on the master address', () => {
    const withDimmer = rgbFixture({
      channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 },
      extraChannels: [{ type: 'dimmer', channel: 1 }],
    })
    const withStrobe = strobeFixture({ channels: { masterDimmer: 1, strobeChannel: 1 } })
    expect(findDuplicateChannelNumbers(withDimmer)).toEqual([])
    expect(findDuplicateChannelNumbers(withStrobe)).toEqual([])
  })

  it('still finds two colour channels on the master address', () => {
    const f = rgbFixture({ channels: { masterDimmer: 1, red: 1, green: 1, blue: 3 } })
    expect(findDuplicateChannelNumbers(f)).toEqual([1])
  })

  it('still finds two channels sharing an address on a custom light', () => {
    const f = customFixture({
      extraChannels: [
        { type: 'red', channel: 1 },
        { type: 'green', channel: 1 },
      ],
    })
    expect(findDuplicateChannelNumbers(f)).toEqual([1])
  })
})

describe('findSharedChannelNumbers', () => {
  it('catches one light overlapping another, which a per-fixture check cannot see', () => {
    const wide = rgbFixture({
      channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 },
      extraChannels: [{ type: 'amber', channel: 11 }],
    })
    const next = rgbFixture({ channels: { masterDimmer: 11, red: 12, green: 13, blue: 14 } })
    expect(findDuplicateChannelNumbers(wide)).toEqual([])
    expect(findDuplicateChannelNumbers(next)).toEqual([])
    expect(findSharedChannelNumbers([wide, next])).toEqual([11])
  })

  it('is empty for lights addressed clear of each other', () => {
    const a = rgbFixture({ channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 } })
    const b = rgbFixture({ channels: { masterDimmer: 11, red: 12, green: 13, blue: 14 } })
    expect(findSharedChannelNumbers([a, b])).toEqual([])
  })

  it('is empty for one par with no dimmer, whose master sits on its red channel', () => {
    const par = rgbFixture({ channels: { masterDimmer: 10, red: 10, green: 11, blue: 12 } })
    expect(findSharedChannelNumbers([par])).toEqual([])
  })

  it('still finds two pars with no dimmer placed on one address', () => {
    const par = rgbFixture({ channels: { masterDimmer: 10, red: 10, green: 11, blue: 12 } })
    const over = rgbFixture({ channels: { masterDimmer: 12, red: 12, green: 13, blue: 14 } })
    expect(findSharedChannelNumbers([par, over])).toEqual([12])
  })
})

describe('fixturesForChannelOccupancyCheck', () => {
  const rgb = rgbLight({ channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 } })

  it('excludes AllCapable strobe snapshots from occupancy checks', () => {
    const config: Pick<
      LightingConfiguration,
      'frontLights' | 'backLights' | 'strobeLights' | 'strobeType'
    > = {
      strobeType: ConfigStrobeType.AllCapable,
      frontLights: [rgb],
      backLights: [],
      strobeLights: [{ ...rgb, id: 'snapshot' }],
    }
    expect(fixturesForChannelOccupancyCheck(config)).toHaveLength(1)
    expect(findSharedChannelNumbersInConfig(config)).toEqual([])
  })

  it('includes dedicated strobe rows in occupancy checks', () => {
    const strobe = strobeLight({ channels: { masterDimmer: 1, strobeChannel: 1 } })
    const config: Pick<
      LightingConfiguration,
      'frontLights' | 'backLights' | 'strobeLights' | 'strobeType'
    > = {
      strobeType: ConfigStrobeType.Dedicated,
      frontLights: [rgb],
      backLights: [],
      strobeLights: [strobe],
    }
    expect(fixturesForChannelOccupancyCheck(config)).toHaveLength(2)
  })
})
