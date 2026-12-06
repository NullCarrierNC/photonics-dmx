import { describe, expect, it } from '@jest/globals'
import {
  DEFAULT_MOVING_HEAD_FIXTURE_CONFIG,
  DEFAULT_STROBE_CHANNEL_VALUES,
  FixtureTypes,
} from '../types'
import {
  loadDmxFixture,
  loadDmxLight,
  parseDmxFixture,
  parseDmxLight,
  rigLightLoader,
} from './fixtureParsing'
import { customFixture, rgbFixture } from '../tests/helpers/testFixtures'

const rgb = (fields: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'tpl-1',
  position: 0,
  fixture: 'rgb',
  label: 'RGB',
  name: 'RGB',
  isStrobeEnabled: false,
  channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 },
  ...fields,
})

function parse(raw: unknown) {
  const faults: string[] = []
  const fixture = parseDmxFixture(raw, 'lights[0]', (message) => faults.push(message))
  return { fixture, faults }
}

describe('parseDmxFixture', () => {
  it('reads a sound moving head as it is', () => {
    const raw = rgb({
      fixture: 'rgb/mh',
      group: 'front',
      universe: 2,
      mount: 'ceiling',
      channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, pan: 5, tilt: 6, strobeChannel: 7 },
      config: { ...DEFAULT_MOVING_HEAD_FIXTURE_CONFIG },
      strobeValues: { ...DEFAULT_STROBE_CHANNEL_VALUES },
      extraChannels: [{ type: 'fixed', channel: 8, value: 20 }],
      brightnessScaling: { red: 80 },
    })

    expect(parse(raw)).toEqual({ fixture: raw, faults: [] })
  })

  it.each([
    ['no type', undefined],
    ['a null type', null],
    ['a number for a type', 3],
    ['an empty type', ''],
  ])('reports a fixture with %s as a value to reset', (_, fixture) => {
    const kinds: string[] = []
    const raw = rgb({ fixture })

    expect(parseDmxFixture(raw, 'lights[0]', (_m, kind) => kinds.push(kind))).toBeNull()
    expect(kinds).toEqual(['reset'])
  })

  it('reports a type name this build lacks as an unknown type', () => {
    const kinds: string[] = []

    parseDmxFixture(rgb({ fixture: 'fog-machine' }), 'lights[0]', (_m, kind) => kinds.push(kind))

    expect(kinds).toEqual(['unknownType'])
  })

  it('refuses a retired fixture type', () => {
    expect(parse(rgb({ fixture: 'rgbw' })).fixture).toBeNull()
  })

  it('reports and drops a field no fixture has', () => {
    const { fixture, faults } = parse(rgb({ hasStrobeChannel: true }))

    expect(fixture).toEqual(rgb())
    expect(faults).toEqual(['lights[0].hasStrobeChannel is not a fixture field'])
  })

  it('reports an unusable channel number and leaves it unassigned', () => {
    const { fixture, faults } = parse(
      rgb({ channels: { masterDimmer: 1, red: 2, green: 700, blue: 4 } }),
    )

    expect(fixture?.channels).toEqual({ masterDimmer: 1, red: 2, green: 0, blue: 4 })
    expect(faults).toEqual([
      'lights[0].channels.green must be an integer DMX channel between 0 and 512',
    ])
  })

  it('keeps the usable strobe values and puts only the bad one back to its default', () => {
    const { fixture, faults } = parse(rgb({ strobeValues: { slow: 1, medium: 2, fast: 3 } }))

    expect(fixture?.strobeValues).toEqual({
      slow: 1,
      medium: 2,
      fast: 3,
      fastest: DEFAULT_STROBE_CHANNEL_VALUES.fastest,
    })
    expect(faults).toEqual(['lights[0].strobeValues.fastest must be an integer between 0 and 255'])
  })

  it('reports a config key no fixture config has', () => {
    const { fixture, faults } = parse(
      rgb({
        fixture: 'rgb/mh',
        channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, pan: 5, tilt: 6 },
        config: { ...DEFAULT_MOVING_HEAD_FIXTURE_CONFIG, spin: true },
      }),
    )

    expect(fixture?.config).toEqual(DEFAULT_MOVING_HEAD_FIXTURE_CONFIG)
    expect(faults).toEqual(['lights[0].config.spin is not a fixture config field'])
  })

  it('tells a dropped key apart from a value put back to its default', () => {
    const reports: Array<[string, string]> = []
    parseDmxFixture(
      rgb({ hasStrobeChannel: true, channels: { masterDimmer: 1, red: 2, green: 700, blue: 4 } }),
      'lights[0]',
      (message, kind) => reports.push([message, kind]),
    )

    expect(reports).toEqual([
      ['lights[0].channels.green must be an integer DMX channel between 0 and 512', 'reset'],
      ['lights[0].hasStrobeChannel is not a fixture field', 'dropped'],
    ])
  })

  it('drops an unusable extra channel and keeps the rest', () => {
    const { fixture, faults } = parse(
      rgb({
        extraChannels: [
          { type: 'infrared', channel: 5 },
          { type: 'amber', channel: 6 },
        ],
      }),
    )

    expect(fixture?.extraChannels).toEqual([{ type: 'amber', channel: 6 }])
    expect(faults).toEqual(['lights[0].extraChannels[0].type must be a valid extra-channel type'])
  })

  it('reads a dimmer extra channel as it is', () => {
    const raw = rgb({ extraChannels: [{ type: 'dimmer', channel: 5 }] })

    expect(parse(raw)).toEqual({ fixture: raw, faults: [] })
  })

  it('drops a scale and a value from a dimmer extra channel, and reports each', () => {
    const reports: Array<[string, string]> = []
    const fixture = parseDmxFixture(
      rgb({ extraChannels: [{ type: 'dimmer', channel: 5, value: 9, scale: 40 }] }),
      'lights[0]',
      (message, kind) => reports.push([message, kind]),
    )

    expect(fixture?.extraChannels).toEqual([{ type: 'dimmer', channel: 5 }])
    expect(reports).toEqual([
      ['lights[0].extraChannels[0].value is only valid on a fixed channel', 'dropped'],
      ['lights[0].extraChannels[0].scale is not valid on a dimmer channel', 'dropped'],
    ])
  })

  it('completes a partial moving-head config and reports a value of the wrong kind', () => {
    const { fixture, faults } = parse(
      rgb({
        fixture: 'rgb/mh',
        channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, pan: 5, tilt: 6 },
        config: { panRangeDeg: 360, invertPan: 'yes' },
      }),
    )

    expect(fixture?.config).toEqual({
      ...DEFAULT_MOVING_HEAD_FIXTURE_CONFIG,
      panRangeDeg: 360,
      panStageDeg: 180,
    })
    expect(faults).toEqual(['lights[0].config.invertPan must be true or false'])
  })

  it('reports a config that is an object of another kind, such as a date', () => {
    const { fixture, faults } = parse(
      rgb({
        fixture: 'rgb/mh',
        channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, pan: 5, tilt: 6 },
        config: new Date(0),
      }),
    )

    expect(fixture?.config).toBeUndefined()
    expect(faults).toEqual(['lights[0].config must be a plain object'])
  })

  it('reads a single channel light as it is', () => {
    const raw = rgb({
      fixture: 'single',
      channels: { masterDimmer: 7 },
      extraChannels: [
        { type: 'dimmer', channel: 8 },
        { type: 'fixed', channel: 9, value: 20 },
      ],
    })

    expect(parse(raw)).toEqual({ fixture: raw, faults: [] })
  })

  it('drops the channels a single channel light does not have, and reports each', () => {
    const reports: Array<[string, string]> = []
    const fixture = parseDmxFixture(
      rgb({ fixture: 'single', channels: { masterDimmer: 7, red: 8, strobeChannel: 9 } }),
      'lights[0]',
      (message, kind) => reports.push([message, kind]),
    )

    expect(fixture?.channels).toEqual({ masterDimmer: 7 })
    expect(reports).toEqual([
      ['lights[0].channels.red is not a channel of a single fixture', 'dropped'],
      ['lights[0].channels.strobeChannel is not a channel of a single fixture', 'dropped'],
    ])
  })

  it('reads a null or empty id as a template with no id, and any other kind as a fault', () => {
    expect(parse(rgb({ id: null }))).toEqual({ fixture: rgb({ id: null }), faults: [] })
    expect(parse(rgb({ id: '' }))).toEqual({ fixture: rgb({ id: null }), faults: [] })
    expect(parse(rgb({ id: 7 })).faults).toEqual(['lights[0].id must be a string or null'])
  })
})

describe('parseDmxFixture for a custom light', () => {
  it('reads one whose channels are all added channels', () => {
    const raw = rgb({
      fixture: 'custom',
      channels: {},
      extraChannels: [
        { type: 'dimmer', channel: 1 },
        { type: 'red', channel: 2, scale: 80 },
        { type: 'uv', channel: 0 },
      ],
    })

    expect(parse(raw)).toEqual({ fixture: raw, faults: [] })
  })

  it('reads a strobe speed channel', () => {
    const raw = rgb({
      fixture: 'custom',
      channels: {},
      extraChannels: [
        { type: 'red', channel: 1 },
        { type: 'strobe', channel: 2 },
      ],
      strobeValues: { ...DEFAULT_STROBE_CHANNEL_VALUES },
    })

    expect(parse(raw)).toEqual({ fixture: raw, faults: [] })
  })

  it('drops a strobe speed channel added to any other fixture type', () => {
    const { fixture, faults } = parse(rgb({ extraChannels: [{ type: 'strobe', channel: 5 }] }))

    expect(fixture && 'extraChannels' in fixture).toBe(false)
    expect(faults).toEqual([
      'lights[0].extraChannels[0] is a strobe channel, which only a custom fixture adds',
    ])
  })

  it('drops a base channel, which it has none of', () => {
    const { fixture, faults } = parse(rgb({ fixture: 'custom' }))

    expect(fixture?.channels).toEqual({})
    expect(faults).toContain('lights[0].channels.masterDimmer is not a channel of a custom fixture')
  })
})

describe('rigLightLoader across a change of fixture type', () => {
  const load = (raw: unknown, template: Parameters<typeof rigLightLoader>[0][number]) =>
    rigLightLoader([template])(raw, 'frontLights[0]', () => undefined)

  it('holds the master dimmer of a light whose template is now custom as its first channel', () => {
    const stored = rgb({
      id: 'l-1',
      fixtureId: 'tpl-1',
      channels: { masterDimmer: 20, red: 21, green: 22, blue: 23 },
      extraChannels: [{ type: 'white', channel: 24 }],
    })
    const template = customFixture({
      id: 'tpl-1',
      extraChannels: [
        { type: 'dimmer', channel: 1 },
        { type: 'red', channel: 2 },
      ],
    })

    expect(load(stored, template)).toMatchObject({
      fixture: FixtureTypes.CUSTOM,
      channels: {},
      extraChannels: [{ type: 'dimmer', channel: 20 }],
    })
  })

  it('holds the first channel of a custom light whose template is now RGB as its master', () => {
    const stored = rgb({
      id: 'l-1',
      fixtureId: 'tpl-1',
      fixture: 'custom',
      channels: {},
      extraChannels: [
        { type: 'red', channel: 30 },
        { type: 'green', channel: 31 },
      ],
    })

    const light = load(stored, rgbFixture({ id: 'tpl-1' }))

    expect(light?.fixture).toBe(FixtureTypes.RGB)
    expect(light?.channels.masterDimmer).toBe(30)
  })
})

describe('parseDmxLight', () => {
  it('reads the template id a rig light came from', () => {
    const faults: string[] = []
    const light = parseDmxLight(rgb({ fixtureId: 'tpl-1' }), 'frontLights[0]', (m) =>
      faults.push(m),
    )

    expect(light).toEqual(rgb({ fixtureId: 'tpl-1' }))
    expect(faults).toEqual([])
  })

  it('reads a rig light template sync left unplaced', () => {
    const faults: string[] = []
    const raw = rgb({ fixtureId: 'tpl-1', unplaced: true })
    const light = parseDmxLight(raw, 'frontLights[0]', (m) => faults.push(m))

    expect(light).toEqual(raw)
    expect(faults).toEqual([])
  })

  it('drops an unplaced flag that is not true, and reports it', () => {
    const faults: string[] = []
    const light = parseDmxLight(
      rgb({ fixtureId: 'tpl-1', unplaced: 'yes' }),
      'frontLights[0]',
      (m) => faults.push(m),
    )

    expect(light).toEqual(rgb({ fixtureId: 'tpl-1' }))
    expect(faults).toEqual(['frontLights[0].unplaced must be true'])
  })

  it('drops an unplaced flag from a template, which has no placement of its own', () => {
    expect(parse(rgb({ unplaced: true }))).toEqual({
      fixture: rgb(),
      faults: ['lights[0].unplaced is not a fixture field'],
    })
  })
})

describe('loading a stored fixture', () => {
  it('drops the strobeMode key older layout editors wrote, without a fault', () => {
    const faults: string[] = []
    const light = loadDmxLight(
      rgb({ fixtureId: 'tpl-1', strobeMode: 'disabled' }),
      'frontLights[0]',
      (m) => faults.push(m),
    )

    expect(light).toEqual(rgb({ fixtureId: 'tpl-1' }))
    expect(faults).toEqual([])
  })

  it('brings a legacy rgb/s rig light onto rgb with a strobe channel and default speeds', () => {
    const faults: string[] = []
    const light = loadDmxLight(
      rgb({
        fixture: 'rgb/s',
        fixtureId: 'tpl-rgbs',
        channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, strobeSpeed: 6 },
      }),
      'frontLights[0]',
      (m) => faults.push(m),
    )

    expect(light).toMatchObject({
      fixture: FixtureTypes.RGB,
      channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, strobeChannel: 6 },
      strobeValues: DEFAULT_STROBE_CHANNEL_VALUES,
    })
    expect(faults).toEqual([])
  })

  it('returns null for a fixture type no build wrote', () => {
    const faults: string[] = []
    expect(
      loadDmxFixture(rgb({ fixture: 'fog-machine' }), 'lights[0]', (m) => faults.push(m)),
    ).toBeNull()
    expect(faults).toEqual(["lights[0].fixture 'fog-machine' is not a fixture type"])
  })
})
