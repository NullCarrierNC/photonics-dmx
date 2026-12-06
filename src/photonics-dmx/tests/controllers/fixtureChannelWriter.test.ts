/**
 * Fixture channel addressing: where a light's values land, how they are checked and scaled on the
 * way, and how each fault reports. The publisher suites cover it inside whole frames.
 */
import { afterEach, beforeEach, describe, expect, it } from '@jest/globals'
import {
  FixtureChannelWriter,
  strobeChannelChops,
  type LightOutput,
} from '../../controllers/fixtureChannelWriter'
import { applyMasterToFrame, buildMasterChannelPlan } from '../../controllers/masterOutputChannels'
import { MasterOutputState } from '../../controllers/MasterOutputState'
import {
  resetLogConfiguration,
  setLogSink,
  setMinLogLevel,
  type LogEntry,
} from '../../../shared/logger'
import {
  FixtureTypes,
  type DmxFixture,
  type DmxLight,
  type ExtraChannel,
  type RgbLight,
} from '../../types'
import { customLight, singleChannelLight, strobeLight } from '../helpers/testFixtures'

function fixture(overrides: Partial<RgbLight> = {}): RgbLight {
  return {
    id: 'fixture-1',
    fixtureId: 'template-1',
    position: 1,
    fixture: FixtureTypes.RGB,
    label: 'PAR',
    name: 'PAR',
    isStrobeEnabled: false,
    channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 },
    ...overrides,
  }
}

function fixed(channel: number, value: number): ExtraChannel {
  return { type: 'fixed', channel, value }
}

function output(overrides: Partial<LightOutput> = {}): LightOutput {
  return { red: 0, green: 0, blue: 0, intensity: 255, pan: 0, tilt: 0, ...overrides }
}

/** A writer already pointed at one wire buffer and, optionally, an IPC buffer. */
function writerFor(
  wire: Record<number, number>,
  ipc: Record<number, number> | null = null,
): FixtureChannelWriter {
  const writer = new FixtureChannelWriter()
  writer.beginRig([wire], ipc)
  return writer
}

let entries: LogEntry[] = []

beforeEach(() => {
  entries = []
  setMinLogLevel('debug')
  setLogSink((entry) => {
    entries.push(entry)
  })
})

afterEach(() => resetLogConfiguration())

function reported(level: LogEntry['level']): string[] {
  return entries.filter((entry) => entry.level === level).map((entry) => entry.message)
}

describe('FixtureChannelWriter', () => {
  it('writes each channel to every wire buffer and the IPC buffer', () => {
    const writer = new FixtureChannelWriter()
    const wireA: Record<number, number> = {}
    const wireB: Record<number, number> = {}
    const ipc: Record<number, number> = {}
    writer.beginRig([wireA, wireB], ipc)

    writer.writeLight('l1', fixture(), output({ red: 10, green: 20, blue: 30 }), null, false)

    const expected = { 1: 255, 2: 10, 3: 20, 4: 30 }
    expect(wireA).toEqual(expected)
    expect(wireB).toEqual(expected)
    expect(ipc).toEqual(expected)
  })

  it('writes only to the rig begun last', () => {
    const first: Record<number, number> = {}
    const second: Record<number, number> = {}
    const writer = writerFor(first)
    writer.beginRig([second], null)

    writer.writeLight('l1', fixture(), output({ red: 10 }), null, false)

    expect(first).toEqual({})
    expect(second[2]).toBe(10)
  })

  it('clamps values to a byte', () => {
    const wire: Record<number, number> = {}
    writerFor(wire).writeLight('l1', fixture(), output({ red: 300, green: -5 }), null, false)
    expect(wire[2]).toBe(255)
    expect(wire[3]).toBe(0)
  })

  it('scales the wire copy and keeps the IPC copy at cue intent', () => {
    const wire: Record<number, number> = {}
    const ipc: Record<number, number> = {}
    const scaled = fixture({ brightnessScaling: { green: 50 } })

    writerFor(wire, ipc).writeLight('l1', scaled, output({ green: 200 }), null, false)

    expect(wire[3]).toBe(100)
    expect(ipc[3]).toBe(200)
  })

  it('writes fixed channels last and unscaled', () => {
    const wire: Record<number, number> = {}
    const ipc: Record<number, number> = {}
    const pinned = fixture({ brightnessScaling: { green: 50 }, extraChannels: [fixed(3, 7)] })

    writerFor(wire, ipc).writeLight('l1', pinned, output({ green: 200 }), null, false)

    expect(wire[3]).toBe(7)
    expect(ipc[3]).toBe(7)
  })

  it('skips an out-of-range channel and reports it once per light', () => {
    const wire: Record<number, number> = {}
    const writer = writerFor(wire)
    const unassigned = fixture({
      channels: { masterDimmer: 0, red: 2, green: 3, blue: 4 },
    })

    writer.writeLight('l1', unassigned, output(), null, false)
    writer.writeLight('l1', unassigned, output(), null, false)
    writer.writeLight('l2', unassigned, output(), null, false)

    expect(Object.keys(wire)).toEqual(['2', '3', '4'])
    expect(reported('warn').map((message) => message.split(':')[0])).toEqual([
      'Light l1',
      'Light l2',
    ])
  })

  it('writes nothing and reports nothing for a channel at 0', () => {
    const wire: Record<number, number> = {}
    const partial = fixture({
      channels: { masterDimmer: 1, red: 2, green: 0, blue: 4, strobeChannel: 0 },
      extraChannels: [{ type: 'dimmer', channel: 0 }, { type: 'white', channel: 0 }, fixed(0, 9)],
    })

    writerFor(wire).writeLight(
      'l1',
      partial,
      output({ red: 10, green: 20, blue: 30 }),
      'fast',
      false,
    )

    expect(wire).toEqual({ 1: 255, 2: 10, 4: 30 })
    expect(reported('warn')).toEqual([])
  })

  describe("a light whose address leaves its template's channels outside the universe", () => {
    const template = fixture({
      id: 'template-1',
      extraChannels: [{ type: 'white', channel: 5 }],
    })
    const atTheTop = fixture({
      channels: { masterDimmer: 510, red: 511, green: 512, blue: 0 },
      extraChannels: [{ type: 'white', channel: 0 }],
    })
    const writerWith = (found: DmxFixture): FixtureChannelWriter => {
      const writer = new FixtureChannelWriter(() => found)
      writer.beginRig([{}], null)
      return writer
    }

    it('reports the channels once', () => {
      const writer = writerWith(template)
      writer.writeLight('l1', atTheTop, output(), null, false)
      writer.writeLight('l1', atTheTop, output(), null, false)

      expect(reported('warn')).toEqual([
        'Light l1: blue, extra channel 1 (white) fall outside DMX 1-512 at this address; skipping',
      ])
    })

    it('reports them for a light no light state reached', () => {
      const lights = new Map<string, DmxLight>([['l1', atTheTop]])
      writerWith(template).writeUnvisited(lights, new Set(), new Set(), null)

      expect(reported('warn')).toHaveLength(1)
    })

    it('reports nothing for channels the template leaves at 0', () => {
      const unused = fixture({
        id: 'template-1',
        channels: { masterDimmer: 1, red: 2, green: 3, blue: 0 },
        extraChannels: [{ type: 'white', channel: 0 }],
      })
      writerWith(unused).writeLight('l1', atTheTop, output(), null, false)

      expect(reported('warn')).toEqual([])
    })
  })

  it('reports a fault again after resetFaultReports', () => {
    const writer = writerFor({})
    const unassigned = fixture({
      channels: { masterDimmer: 0, red: 2, green: 3, blue: 4 },
    })

    writer.writeLight('l1', unassigned, output(), null, false)
    writer.writeLight('l1', unassigned, output(), null, false)
    expect(reported('warn')).toHaveLength(1)

    writer.resetFaultReports()
    writer.writeLight('l1', unassigned, output(), null, false)
    expect(reported('warn')).toHaveLength(2)
  })

  it('writes nothing for a fixture type this build does not know and reports it once', () => {
    const wire: Record<number, number> = {}
    const writer = writerFor(wire)
    // A type a later build could store, reaching the writer without the parser's check.
    const storedType: string = 'rgbw'
    const unknownType = fixture({
      fixture: storedType as FixtureTypes.RGB,
      extraChannels: [fixed(9, 100)],
    })

    writer.writeLight('l1', unknownType, output({ red: 10 }), null, false)
    writer.writeLight('l1', unknownType, output({ red: 10 }), null, false)
    writer.writeUnvisited(new Map([['l1', unknownType]]), new Set(), new Set(), null)

    expect(wire).toEqual({})
    expect(reported('error')).toHaveLength(1)
  })

  it('writes fixed channels for planned fixtures no light state reached', () => {
    const wire: Record<number, number> = {}
    const fixtures = new Map<string, DmxLight>([
      ['visited', fixture({ extraChannels: [fixed(10, 5)] })],
      ['unvisited', fixture({ extraChannels: [fixed(11, 6)] })],
      ['unplanned', fixture()],
    ])

    writerFor(wire).writeUnvisited(fixtures, new Set(['visited']), new Set(), null)

    expect(wire).toEqual({ 11: 6 })
  })
})

describe('FixtureChannelWriter strobe channel', () => {
  const ownValues = { slow: 1, medium: 2, fast: 3, fastest: 4 }
  const templateValues = { slow: 10, medium: 20, fast: 30, fastest: 40 }
  const chopping = (overrides: Partial<RgbLight> = {}): RgbLight =>
    fixture({
      channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, strobeChannel: 5 },
      ...overrides,
    })
  const template = fixture({ id: 'template-1', strobeValues: templateValues })
  const writerWithTemplate = (wire: Record<number, number>): FixtureChannelWriter => {
    const writer = new FixtureChannelWriter((fixtureId) =>
      fixtureId === 'template-1' ? template : undefined,
    )
    writer.beginRig([wire], null)
    return writer
  }

  it("writes the template's value for a light with none of its own", () => {
    const wire: Record<number, number> = {}
    writerWithTemplate(wire).writeLight('l1', chopping(), output(), 'fast', false)
    expect(wire[5]).toBe(30)
  })

  it("writes the light's own value over its template's", () => {
    const wire: Record<number, number> = {}
    const own = chopping({ strobeValues: ownValues })
    writerWithTemplate(wire).writeLight('l1', own, output(), 'fast', false)
    expect(wire[5]).toBe(3)
  })

  it("writes the template's value for a chopping light no light state reached", () => {
    const wire: Record<number, number> = {}
    const lights = new Map<string, DmxLight>([['l1', chopping()]])
    writerWithTemplate(wire).writeUnvisited(lights, new Set(), new Set(['l1']), 'slow')
    expect(wire[5]).toBe(10)
  })

  it('writes the default value for a light whose template has none', () => {
    const wire: Record<number, number> = {}
    writerFor(wire).writeLight('l1', chopping(), output(), 'fast', false)
    expect(wire[5]).toBe(192)
  })
})

describe('FixtureChannelWriter dimmer channel', () => {
  const dimmer = (channel: number): ExtraChannel => ({ type: 'dimmer', channel })
  const lit = output({ red: 255, green: 0, blue: 128, intensity: 150 })

  it('carries the intensity on every dimmer channel, as the master dimmer does', () => {
    const wire: Record<number, number> = {}
    const ipc: Record<number, number> = {}
    const light = fixture({ extraChannels: [dimmer(5), dimmer(6)] })

    writerFor(wire, ipc).writeLight('l1', light, lit, null, false)

    expect(wire).toEqual({ 1: 150, 2: 255, 3: 0, 4: 128, 5: 150, 6: 150 })
    expect(ipc).toEqual(wire)
  })

  it('writes it beside a colour mix plan', () => {
    const wire: Record<number, number> = {}
    const light = fixture({ extraChannels: [{ type: 'white', channel: 5 }, dimmer(6)] })

    writerFor(wire).writeLight(
      'l1',
      light,
      output({ red: 200, green: 200, blue: 200 }),
      null,
      false,
    )

    expect(wire).toEqual({ 1: 255, 2: 0, 3: 0, 4: 0, 5: 200, 6: 255 })
  })

  it('leaves it unscaled when the colour channels are trimmed', () => {
    const wire: Record<number, number> = {}
    const light = fixture({
      brightnessScaling: { red: 50 },
      extraChannels: [{ type: 'dimmer', channel: 5, scale: 50 }],
    })

    writerFor(wire).writeLight('l1', light, lit, null, false)

    expect(wire[2]).toBe(128)
    expect(wire[5]).toBe(150)
  })

  describe('on a fixture with no dimmer of its own', () => {
    const folded = (extraChannels: ExtraChannel[]): RgbLight =>
      fixture({ channels: { masterDimmer: 1, red: 1, green: 2, blue: 3 }, extraChannels })

    it('holds it open at full while lit, with the intensity on the colour alone', () => {
      const wire: Record<number, number> = {}
      const ipc: Record<number, number> = {}

      writerFor(wire, ipc).writeLight('l1', folded([dimmer(5), dimmer(6)]), lit, null, false)

      expect(wire).toEqual({ 1: 150, 2: 0, 3: 75, 5: 255, 6: 255 })
      expect(ipc).toEqual(wire)
    })

    it('holds it open at full while dark', () => {
      const wire: Record<number, number> = {}

      writerFor(wire).writeLight('l1', folded([dimmer(5)]), output({ intensity: 0 }), null, false)

      expect(wire).toEqual({ 1: 0, 2: 0, 3: 0, 5: 255 })
    })

    it('stays open under the master fader at half, which scales the colour once', () => {
      const wire: Record<number, number> = {}
      const light = folded([dimmer(5)])
      const master = new MasterOutputState()
      master.setDimmerPercent(50)

      writerFor(wire).writeLight('l1', light, lit, null, false)

      expect(applyMasterToFrame(wire, buildMasterChannelPlan([light]), master)).toEqual({
        1: 75,
        2: 0,
        3: 38,
        5: 255,
      })
    })

    it('holds it open beside a colour mix plan', () => {
      const wire: Record<number, number> = {}
      const light = folded([{ type: 'white', channel: 4 }, dimmer(5)])

      writerFor(wire).writeLight(
        'l1',
        light,
        output({ red: 200, green: 200, blue: 200, intensity: 128 }),
        null,
        false,
      )

      expect(wire).toEqual({ 1: 0, 2: 0, 3: 0, 4: 100, 5: 255 })
    })

    it('gives way to a fixed channel on the same address', () => {
      const wire: Record<number, number> = {}

      writerFor(wire).writeLight('l1', folded([dimmer(5), fixed(5, 9)]), lit, null, false)

      expect(wire[5]).toBe(9)
    })

    it('gives way to a colour channel on the same address', () => {
      const wire: Record<number, number> = {}

      writerFor(wire).writeLight('l1', folded([dimmer(1), dimmer(3)]), lit, null, false)

      expect(wire).toEqual({ 1: 150, 2: 0, 3: 75 })
    })
  })

  it('gives way to a fixed channel on the same address', () => {
    const wire: Record<number, number> = {}
    const light = fixture({ extraChannels: [dimmer(5), fixed(5, 9)] })

    writerFor(wire).writeLight('l1', light, lit, null, false)

    expect(wire[5]).toBe(9)
  })

  it('skips one at 0 with nothing to report', () => {
    const wire: Record<number, number> = {}
    writerFor(wire).writeLight('l1', fixture({ extraChannels: [dimmer(0)] }), lit, null, false)

    expect(Object.keys(wire)).toEqual(['1', '2', '3', '4'])
    expect(reported('warn')).toEqual([])
  })

  it('skips one outside the universe and reports it once per light', () => {
    const wire: Record<number, number> = {}
    const writer = writerFor(wire)
    const light = fixture({ extraChannels: [dimmer(600)] })

    writer.writeLight('l1', light, lit, null, false)
    writer.writeLight('l1', light, lit, null, false)

    expect(Object.keys(wire)).toEqual(['1', '2', '3', '4'])
    expect(reported('warn')).toHaveLength(1)
  })

  it('writes nothing on it for a fixture no light state reached', () => {
    const wire: Record<number, number> = {}
    const lights = new Map<string, DmxLight>([
      ['l1', fixture({ extraChannels: [dimmer(5), fixed(6, 9)] })],
    ])

    writerFor(wire).writeUnvisited(lights, new Set(), new Set(), null)

    expect(wire).toEqual({ 6: 9 })
  })
})

describe('FixtureChannelWriter single channel light', () => {
  const lit = output({ red: 255, green: 64, blue: 0, intensity: 180 })

  it('writes only the intensity on its master dimmer', () => {
    const wire: Record<number, number> = {}
    const ipc: Record<number, number> = {}

    writerFor(wire, ipc).writeLight('l1', singleChannelLight(), lit, null, false)

    expect(wire).toEqual({ 1: 180 })
    expect(ipc).toEqual(wire)
  })

  it('writes its dimmer and fixed extras', () => {
    const wire: Record<number, number> = {}
    const light = singleChannelLight({
      extraChannels: [{ type: 'dimmer', channel: 2 }, fixed(3, 40)],
    })

    writerFor(wire).writeLight('l1', light, lit, null, false)

    expect(wire).toEqual({ 1: 180, 2: 180, 3: 40 })
  })

  it('writes nothing on a colour extra it carries, and reports it once', () => {
    const wire: Record<number, number> = {}
    const writer = writerFor(wire)
    const light = singleChannelLight({ extraChannels: [{ type: 'white', channel: 2 }] })

    writer.writeLight('l1', light, lit, null, false)
    writer.writeLight('l1', light, lit, null, false)

    expect(wire).toEqual({ 1: 180 })
    expect(reported('warn')).toHaveLength(1)
  })
})

describe('FixtureChannelWriter on a master address its strobe channel shares', () => {
  const lit = output({ red: 255, green: 0, blue: 128, intensity: 200 })

  it.each([
    ['not strobing', null, 0],
    ['strobing', 'fast', 192],
  ] as const)('writes the colour as the cue holds it while %s', (_label, slot, shared) => {
    const wire: Record<number, number> = {}
    const ipc: Record<number, number> = {}
    const light = fixture({
      channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, strobeChannel: 1 },
    })

    writerFor(wire, ipc).writeLight('l1', light, lit, slot, false)

    expect(wire).toEqual({ 1: shared, 2: 255, 3: 0, 4: 128 })
    expect(ipc).toEqual(wire)
  })

  it('scales the colour by the intensity when a colour channel shares the address too', () => {
    const wire: Record<number, number> = {}
    const light = fixture({
      channels: { masterDimmer: 1, red: 1, green: 2, blue: 3, strobeChannel: 1 },
    })

    writerFor(wire).writeLight('l1', light, lit, null, false)

    expect(wire).toEqual({ 1: 0, 2: 0, 3: 100 })
  })

  it.each([
    ['not strobing', null, 0],
    ['strobing', 'fast', 192],
  ] as const)(
    'writes the strobe value on a strobe fixture with one channel while %s',
    (_label, slot, shared) => {
      const wire: Record<number, number> = {}
      const light = strobeLight({ channels: { masterDimmer: 1, strobeChannel: 1 } })

      writerFor(wire).writeLight('l1', light, lit, slot, false)

      expect(wire).toEqual({ 1: shared })
    },
  )
})

describe('FixtureChannelWriter custom light', () => {
  const halfRed = output({ red: 255, green: 0, blue: 0, intensity: 128 })
  const write = (extraChannels: ExtraChannel[]): Record<number, number> => {
    const wire: Record<number, number> = {}
    writerFor(wire).writeLight('l1', customLight({ extraChannels }), halfRed, null, false)
    return wire
  }

  it('carries its intensity on every dimmer channel and its colour as the cue has it', () => {
    const wire = write([
      { type: 'red', channel: 1 },
      { type: 'green', channel: 2 },
      { type: 'dimmer', channel: 4 },
      { type: 'dimmer', channel: 5 },
    ])

    expect(wire).toEqual({ 1: 255, 2: 0, 4: 128, 5: 128 })
  })

  it('scales its colour by its intensity when it has no dimmer channel', () => {
    const wire = write([
      { type: 'red', channel: 1 },
      { type: 'green', channel: 2 },
    ])

    expect(wire).toEqual({ 1: 128, 2: 0 })
  })

  it('scales its colour when its dimmer channel is at 0', () => {
    const wire = write([
      { type: 'red', channel: 1 },
      { type: 'dimmer', channel: 0 },
    ])

    expect(wire).toEqual({ 1: 128 })
  })

  it('drives a white channel alone from the white in the cue colour', () => {
    const wire: Record<number, number> = {}
    const white = customLight({ extraChannels: [{ type: 'white', channel: 1 }] })
    const writer = writerFor(wire)

    writer.writeLight('l1', white, output({ red: 255, green: 255, blue: 255 }), null, false)
    expect(wire).toEqual({ 1: 255 })

    writer.writeLight('l1', white, output({ red: 255, green: 0, blue: 0 }), null, false)
    expect(wire).toEqual({ 1: 0 })
  })

  it('reports nothing for having no master dimmer', () => {
    write([{ type: 'red', channel: 1 }])

    expect(reported('warn')).toEqual([])
  })

  describe('with a strobe speed channel', () => {
    const chopping = customLight({
      extraChannels: [
        { type: 'red', channel: 1 },
        { type: 'strobe', channel: 2 },
      ],
      strobeValues: { slow: 10, medium: 20, fast: 30, fastest: 40 },
    })

    it('writes the speed for the active strobe, and 0 with none', () => {
      const wire: Record<number, number> = {}
      const writer = writerFor(wire)

      writer.writeLight('l1', chopping, halfRed, 'fast', false)
      expect(wire[2]).toBe(30)

      writer.writeLight('l1', chopping, halfRed, null, false)
      expect(wire[2]).toBe(0)
    })

    it('writes the speed for a chopping light no light state reached', () => {
      const wire: Record<number, number> = {}
      const lights = new Map<string, DmxLight>([['l1', chopping]])

      writerFor(wire).writeUnvisited(lights, new Set(), new Set(['l1']), 'slow')

      expect(wire).toEqual({ 2: 10 })
    })

    it('chops by it as a member of the strobe group', () => {
      expect(strobeChannelChops(chopping, true, 'fast')).toBe(true)
    })
  })

  describe('with a dimmer channel on the address of another of its channels', () => {
    const amber = { red: 255, green: 128, blue: 0 }
    const par = fixture({ channels: { masterDimmer: 1, red: 1, green: 2, blue: 3 } })
    const onRed = customLight({
      extraChannels: [
        { type: 'dimmer', channel: 1 },
        { type: 'red', channel: 1 },
        { type: 'green', channel: 2 },
        { type: 'blue', channel: 3 },
      ],
    })
    const wireOf = (light: DmxLight, intensity: number): Record<number, number> => {
      const wire: Record<number, number> = {}
      writerFor(wire).writeLight('l1', light, output({ ...amber, intensity }), null, false)
      return wire
    }

    it('goes dark at intensity 0', () => {
      expect(wireOf(onRed, 0)).toEqual({ 1: 0, 2: 0, 3: 0 })
    })

    it.each([0, 128, 255])(
      'puts out what the par with its master on its red channel does at intensity %s',
      (intensity) => {
        expect(wireOf(onRed, intensity)).toEqual(wireOf(par, intensity))
      },
    )

    it.each([50, 100])('matches the par under the master fader at %s percent', (percent) => {
      const master = new MasterOutputState()
      master.setDimmerPercent(percent)
      const faded = (light: DmxLight): Record<number, number> =>
        applyMasterToFrame(wireOf(light, 128), buildMasterChannelPlan([light]), master)

      expect(faded(onRed)).toEqual(faded(par))
      expect(faded(onRed)).toEqual(
        percent === 50 ? { 1: 64, 2: 32, 3: 0 } : { 1: 128, 2: 64, 3: 0 },
      )
    })

    it('keeps a fixed value on that address and folds its intensity into its colour', () => {
      const light = customLight({
        extraChannels: [{ type: 'dimmer', channel: 1 }, fixed(1, 200), { type: 'red', channel: 2 }],
      })

      expect(wireOf(light, 128)).toEqual({ 1: 200, 2: 128 })
    })

    it('keeps the strobe speed on that address and folds its intensity into its colour', () => {
      const light = customLight({
        extraChannels: [
          { type: 'dimmer', channel: 1 },
          { type: 'strobe', channel: 1 },
          { type: 'red', channel: 2 },
          { type: 'green', channel: 3 },
          { type: 'blue', channel: 4 },
        ],
        strobeValues: { slow: 10, medium: 20, fast: 30, fastest: 40 },
      })
      const wire: Record<number, number> = {}
      const writer = writerFor(wire)
      const lit = output({ ...amber, intensity: 128 })

      writer.writeLight('l1', light, lit, 'fast', false)
      expect(wire).toEqual({ 1: 30, 2: 128, 3: 64, 4: 0 })

      writer.writeLight('l1', light, lit, null, false)
      expect(wire).toEqual({ 1: 0, 2: 128, 3: 64, 4: 0 })
    })

    it('holds it open beside a dimmer channel with its address to itself', () => {
      const light = customLight({
        extraChannels: [
          { type: 'dimmer', channel: 1 },
          { type: 'red', channel: 1 },
          { type: 'green', channel: 2 },
          { type: 'dimmer', channel: 5 },
        ],
      })

      expect(wireOf(light, 128)).toEqual({ 1: 255, 2: 128, 5: 128 })
    })
  })

  it('carries its intensity on a dimmer channel with its address to itself', () => {
    const light = customLight({
      extraChannels: [
        { type: 'dimmer', channel: 1 },
        { type: 'red', channel: 2 },
        { type: 'green', channel: 3 },
        { type: 'blue', channel: 4 },
      ],
    })
    const wire: Record<number, number> = {}

    writerFor(wire).writeLight(
      'l1',
      light,
      output({ red: 255, green: 128, intensity: 0 }),
      null,
      false,
    )

    expect(wire).toEqual({ 1: 0, 2: 255, 3: 128, 4: 0 })
  })
})

describe('strobeChannelChops', () => {
  const strobeLight = (strobeChannel: number): RgbLight =>
    fixture({
      isStrobeEnabled: true,
      channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, strobeChannel },
    })

  it('chops a strobe-group light whose strobe channel has an address', () => {
    expect(strobeChannelChops(strobeLight(5), true, 'fast')).toBe(true)
  })

  it('leaves a light outside the strobe group alone', () => {
    expect(strobeChannelChops(strobeLight(5), false, 'fast')).toBe(false)
  })

  it.each([
    ['unassigned', 0],
    ['past the universe', 513],
    ['fractional', 5.5],
  ])('leaves a light whose strobe channel is %s to the flash', (_label, channel) => {
    expect(strobeChannelChops(strobeLight(channel), true, 'fast')).toBe(false)
  })
})
