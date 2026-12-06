/**
 * Which lights mix with additive white during a strobe, and — the half that matters more — which
 * stay on substitution while a strobe runs elsewhere in the rig. The mixing itself is covered by
 * the vectors in colorChannelMixer.test.ts.
 */
import { describe, expect, it } from '@jest/globals'
import { DmxPublisher } from '../../controllers/DmxPublisher'
import { OutputFaultHold } from '../../controllers/OutputFaultHold'
import { fakeSenderManager } from '../helpers/fakeSenderManager'
import { LightStateManager } from '../../controllers/sequencer/LightStateManager'
import { StrobeStateManager } from '../../controllers/StrobeStateManager'
import {
  ConfigStrobeType,
  DEFAULT_STROBE_CHANNEL_VALUES,
  FixtureTypes,
  type DmxLight,
  type DmxRig,
  type ExtraChannel,
  type RGBIO,
  type RgbDmxChannels,
  type StrobeChannelValues,
} from '../../types'
import { OutputPacing } from '../../controllers/outputPacing'

function rgbio(overrides: Partial<RGBIO> = {}): RGBIO {
  return { red: 0, green: 0, blue: 0, intensity: 0, opacity: 1, blendMode: 'replace', ...overrides }
}

interface LightSpec {
  id: string
  channels: RgbDmxChannels
  extraChannels?: ExtraChannel[]
  isStrobeEnabled?: boolean
  group?: 'front' | 'strobe'
  fixture?: FixtureTypes.RGB
  strobeValues?: StrobeChannelValues
}

function makeLight(spec: LightSpec, group: 'front' | 'strobe'): DmxLight {
  return {
    id: spec.id,
    fixtureId: `tpl-${spec.id}`,
    position: 1,
    name: spec.id,
    label: spec.id,
    fixture: spec.fixture ?? FixtureTypes.RGB,
    isStrobeEnabled: spec.isStrobeEnabled ?? false,
    group,
    universe: 1,
    mount: 'floor',
    channels: spec.channels,
    ...(spec.extraChannels ? { extraChannels: spec.extraChannels } : {}),
    ...(spec.strobeValues ? { strobeValues: spec.strobeValues } : {}),
  }
}

/** Builds a rig as LightsLayout saves one: a `None` rig has an empty `strobeLights` regardless
 *  of the per-fixture toggles. */
function makeRig(lights: LightSpec[], strobeType = ConfigStrobeType.AllCapable): DmxRig {
  const front = lights
    .filter((l) => (l.group ?? 'front') === 'front')
    .map((l) => makeLight(l, 'front'))
  const strobe =
    strobeType === ConfigStrobeType.None
      ? []
      : lights.filter((l) => l.group === 'strobe').map((l) => makeLight(l, 'strobe'))
  return {
    id: 'rig-1',
    name: 'Rig',
    active: true,
    config: {
      numLights: front.length,
      lightLayout: { id: 'two-rows', label: 'Two Rows (one in front of the other)' },
      strobeType,
      frontLights: front,
      backLights: [],
      strobeLights: strobe,
    },
  }
}

function setup(
  lights: LightSpec[],
  strobeType = ConfigStrobeType.AllCapable,
): {
  publisher: DmxPublisher
  strobe: StrobeStateManager
  publish(states: Record<string, RGBIO>): Record<number, number>
} {
  const sender = fakeSenderManager()
  const strobe = new StrobeStateManager()
  // Pinned rather than left to the shipped default, since these cases are about what
  // `strobe-rgbw` does either side of the strobe gate.
  const publisher = new DmxPublisher(sender, new LightStateManager(), strobe, {
    outputPacing: new OutputPacing(),
    faultHold: new OutputFaultHold(),
    whiteChannelMixMode: 'strobe-rgbw',
  })
  publisher.updateActiveRigs([makeRig(lights, strobeType)])
  return {
    publisher,
    strobe,
    publish(states): Record<number, number> {
      publisher.publish(new Map(Object.entries(states)))
      const calls = sender.send.mock.calls
      return calls[calls.length - 1]![1] as Record<number, number>
    },
  }
}

const RGB = { masterDimmer: 1, red: 2, green: 3, blue: 4 }
const WHITE_EXTRA: ExtraChannel[] = [{ type: 'white', channel: 5 }]

/** An RGBW in the strobe group, strobe-enabled. */
const STROBE_RGBW: LightSpec = {
  id: 's1',
  channels: RGB,
  extraChannels: WHITE_EXTRA,
  group: 'strobe',
  isStrobeEnabled: true,
}

const WHITE_FLASH = rgbio({ red: 255, green: 255, blue: 255, intensity: 255 })

describe('DmxPublisher — RGBW strobes drive white and rgb together', () => {
  it('fires every emitter on a strobe-group RGBW while a strobe holds the slot', () => {
    const ctx = setup([STROBE_RGBW])
    ctx.strobe.setActive('fast', 'net')
    const buf = ctx.publish({ s1: WHITE_FLASH })
    expect(buf[5]).toBe(255)
    expect([buf[2], buf[3], buf[4]]).toEqual([255, 255, 255])
    expect(buf[1]).toBe(255)
  })

  it('keeps the flash hue — a red strobe does not gain white', () => {
    const ctx = setup([STROBE_RGBW])
    ctx.strobe.setActive('fastest', 'net')
    const buf = ctx.publish({ s1: rgbio({ red: 255, intensity: 255 }) })
    expect(buf[5]).toBe(0)
    expect([buf[2], buf[3], buf[4]]).toEqual([255, 0, 0])
  })

  it('substitutes on the same fixture once the strobe releases the slot', () => {
    const ctx = setup([STROBE_RGBW])
    ctx.strobe.setActive('fast', 'net')
    expect(ctx.publish({ s1: WHITE_FLASH })[2]).toBe(255)

    ctx.strobe.setActive(null, 'net')
    const buf = ctx.publish({ s1: WHITE_FLASH })
    expect(buf[5]).toBe(255)
    expect([buf[2], buf[3], buf[4]]).toEqual([0, 0, 0])
  })

  it('leaves a front-group RGBW substituting in the very frame a strobe runs', () => {
    // One rig, one frame, one colour: only the strobe light goes additive.
    const front: LightSpec = {
      id: 'f1',
      channels: { ...RGB, masterDimmer: 11, red: 12, green: 13, blue: 14 },
      extraChannels: [{ type: 'white', channel: 15 }],
    }
    const ctx = setup([STROBE_RGBW, front])
    ctx.strobe.setActive('medium', 'net')
    const buf = ctx.publish({ s1: WHITE_FLASH, f1: WHITE_FLASH })
    expect([buf[5], buf[2], buf[3], buf[4]]).toEqual([255, 255, 255, 255])
    expect([buf[15], buf[12], buf[13], buf[14]]).toEqual([255, 0, 0, 0])
  })

  it('leaves everything substituting on a rig whose strobe mode is None', () => {
    const ctx = setup([{ ...STROBE_RGBW, group: 'front' }], ConfigStrobeType.None)
    ctx.strobe.setActive('fast', 'net')
    const buf = ctx.publish({ s1: WHITE_FLASH })
    expect([buf[5], buf[2], buf[3], buf[4]]).toEqual([255, 0, 0, 0])
  })

  it('honours the isStrobeEnabled gate on a strobe-group fixture', () => {
    const ctx = setup([{ ...STROBE_RGBW, isStrobeEnabled: false }])
    ctx.strobe.setActive('fast', 'net')
    const buf = ctx.publish({ s1: WHITE_FLASH })
    expect([buf[5], buf[2], buf[3], buf[4]]).toEqual([255, 0, 0, 0])
  })

  it('leaves a plain RGB strobe fixture on the per-channel path', () => {
    const ctx = setup([{ id: 's1', channels: RGB, group: 'strobe', isStrobeEnabled: true }])
    ctx.strobe.setActive('fast', 'net')
    const buf = ctx.publish({ s1: WHITE_FLASH })
    expect([buf[2], buf[3], buf[4]]).toEqual([255, 255, 255])
    expect(Object.keys(buf).sort()).toEqual(['1', '2', '3', '4'])
  })

  it('fires every emitter on a strobe-row RGBW in a Dedicated rig', () => {
    const ctx = setup([STROBE_RGBW], ConfigStrobeType.Dedicated)
    ctx.strobe.setActive('slow', 'net')
    const buf = ctx.publish({ s1: WHITE_FLASH })
    expect([buf[5], buf[2], buf[3], buf[4]]).toEqual([255, 255, 255, 255])
  })

  it('mixes additively for a front strobe-channel light', () => {
    const ctx = setup(
      [
        {
          id: 's1',
          channels: { ...RGB, strobeChannel: 6 },
          extraChannels: WHITE_EXTRA,
          isStrobeEnabled: true,
        },
      ],
      ConfigStrobeType.AllCapable,
    )
    ctx.strobe.setActive('medium', 'net')
    const buf = ctx.publish({ s1: WHITE_FLASH })
    expect(buf[6]).toBe(DEFAULT_STROBE_CHANNEL_VALUES.medium)
    expect([buf[5], buf[2], buf[3], buf[4]]).toEqual([255, 255, 255, 255])
  })

  it('drives the latched peak additively on an RGBW with a hardware strobe channel', () => {
    const ctx = setup([
      {
        ...STROBE_RGBW,
        channels: { ...RGB, strobeChannel: 6 },
        strobeValues: { slow: 10, medium: 20, fast: 30, fastest: 40 },
      },
    ])
    ctx.strobe.setActive('fast', 'net')
    // Peak frame sets the latch; the dark frame that follows holds it.
    ctx.publish({ s1: WHITE_FLASH })
    const buf = ctx.publish({ s1: rgbio() })
    expect(buf[6]).toBe(30)
    expect([buf[5], buf[2], buf[3], buf[4]]).toEqual([255, 255, 255, 255])
  })
})

describe('DmxPublisher — White Channel Mix Mode', () => {
  const RED_WASH = rgbio({ red: 255, intensity: 255 })

  it("keeps a strobing light on substitution under 'w-only'", () => {
    const ctx = setup([STROBE_RGBW])
    ctx.publisher.setWhiteChannelMixMode('w-only')
    ctx.strobe.setActive('fast', 'net')
    const buf = ctx.publish({ s1: WHITE_FLASH })
    expect([buf[5], buf[2], buf[3], buf[4]]).toEqual([255, 0, 0, 0])
  })

  it("keeps a strobe-channel light on substitution under 'w-only'", () => {
    const ctx = setup(
      [
        {
          id: 's1',
          channels: { ...RGB, strobeChannel: 6 },
          extraChannels: WHITE_EXTRA,
          isStrobeEnabled: true,
        },
      ],
      ConfigStrobeType.AllCapable,
    )
    ctx.publisher.setWhiteChannelMixMode('w-only')
    ctx.strobe.setActive('medium', 'net')
    const buf = ctx.publish({ s1: WHITE_FLASH })
    // The hardware chop still runs; only the colour mixing changes.
    expect(buf[6]).toBe(DEFAULT_STROBE_CHANNEL_VALUES.medium)
    expect([buf[5], buf[2], buf[3], buf[4]]).toEqual([255, 0, 0, 0])
  })

  it("mixes a plain wash additively under 'always-rgbw', with no strobe running", () => {
    const ctx = setup([{ id: 'f1', channels: RGB, extraChannels: WHITE_EXTRA }])
    ctx.publisher.setWhiteChannelMixMode('always-rgbw')
    const buf = ctx.publish({ f1: WHITE_FLASH })
    expect([buf[5], buf[2], buf[3], buf[4]]).toEqual([255, 255, 255, 255])
  })

  it("leaves a saturated wash unchanged under 'always-rgbw'", () => {
    const ctx = setup([{ id: 'f1', channels: RGB, extraChannels: WHITE_EXTRA }])
    ctx.publisher.setWhiteChannelMixMode('always-rgbw')
    const buf = ctx.publish({ f1: RED_WASH })
    expect([buf[5], buf[2], buf[3], buf[4]]).toEqual([0, 255, 0, 0])
  })

  it("leaves a non-strobing wash substituting under 'strobe-rgbw'", () => {
    const ctx = setup([{ id: 'f1', channels: RGB, extraChannels: WHITE_EXTRA }])
    const buf = ctx.publish({ f1: WHITE_FLASH })
    expect([buf[5], buf[2], buf[3], buf[4]]).toEqual([255, 0, 0, 0])
  })

  it('hot-swaps on the next published frame', () => {
    const ctx = setup([{ id: 'f1', channels: RGB, extraChannels: WHITE_EXTRA }])
    expect(ctx.publish({ f1: WHITE_FLASH })[2]).toBe(0)

    ctx.publisher.setWhiteChannelMixMode('always-rgbw')
    expect(ctx.publish({ f1: WHITE_FLASH })[2]).toBe(255)

    ctx.publisher.setWhiteChannelMixMode('w-only')
    expect(ctx.publish({ f1: WHITE_FLASH })[2]).toBe(0)
  })

  it('ships always-rgbw, so an unconfigured rig mixes additively', () => {
    const sender = fakeSenderManager()
    const publisher = new DmxPublisher(sender, new LightStateManager(), new StrobeStateManager(), {
      outputPacing: new OutputPacing(),
      faultHold: new OutputFaultHold(),
    })
    publisher.updateActiveRigs([makeRig([{ id: 'f1', channels: RGB, extraChannels: WHITE_EXTRA }])])
    publisher.publish(new Map([['f1', WHITE_FLASH]]))
    const buf = sender.send.mock.calls.at(-1)![1] as Record<number, number>
    expect([buf[5], buf[2], buf[3], buf[4]]).toEqual([255, 255, 255, 255])
  })

  it('honours the constructor option', () => {
    const sender = fakeSenderManager()
    const publisher = new DmxPublisher(sender, new LightStateManager(), new StrobeStateManager(), {
      outputPacing: new OutputPacing(),
      faultHold: new OutputFaultHold(),
      whiteChannelMixMode: 'always-rgbw',
    })
    publisher.updateActiveRigs([makeRig([{ id: 'f1', channels: RGB, extraChannels: WHITE_EXTRA }])])
    publisher.publish(new Map([['f1', WHITE_FLASH]]))
    const buf = sender.send.mock.calls.at(-1)![1] as Record<number, number>
    expect([buf[5], buf[2], buf[3], buf[4]]).toEqual([255, 255, 255, 255])
  })
})
