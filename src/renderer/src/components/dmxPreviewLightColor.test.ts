import { describe, expect, it } from '@jest/globals'
import { type DmxLight, type RgbFixture } from '../../../photonics-dmx/types'
import {
  applyChannelMixPlan,
  buildChannelMixPlan,
} from '../../../photonics-dmx/helpers/colorChannelMixer'
import { FixtureChannelWriter } from '../../../photonics-dmx/controllers/fixtureChannelWriter'
import {
  applyMasterToFrame,
  buildMasterChannelPlan,
} from '../../../photonics-dmx/controllers/masterOutputChannels'
import { MasterOutputState } from '../../../photonics-dmx/controllers/MasterOutputState'
import {
  customFixture,
  customLight,
  rgbFixture,
  rgbLight,
  rgbMovingHeadFixture,
  singleChannelFixture,
  strobeFixture,
} from '../../../photonics-dmx/tests/helpers/testFixtures'
import { getDmxPreviewLightColor, getLightColorChannelBreakdown } from './dmxPreviewLightColor'

const RGB = { masterDimmer: 1, red: 2, green: 3, blue: 4 }

describe('getDmxPreviewLightColor with extra channels', () => {
  it('shows amber (not black) when the mixer diverted energy to an amber channel', () => {
    // Vector #4: an RGB+amber fixture on cue colour (255,191,0) publishes rgb=0, amber=255.
    const f = rgbFixture({ channels: RGB, extraChannels: [{ type: 'amber', channel: 5 }] })
    const dmx = { 1: 255, 2: 0, 3: 0, 4: 0, 5: 255 }
    const { r, g, b } = getDmxPreviewLightColor(f, dmx)
    // amber emitter (1, 0.75, 0) × 255 → roughly (255, 191, 0), not black.
    expect(r).toBe(255)
    expect(g).toBe(191)
    expect(b).toBe(0)
  })

  it('leaves a plain RGB fixture preview unchanged', () => {
    const f = rgbFixture({ channels: RGB })
    const dmx = { 1: 255, 2: 200, 3: 100, 4: 50 }
    expect(getDmxPreviewLightColor(f, dmx)).toEqual({ r: 200, g: 100, b: 50 })
  })

  it('ignores fixed channels in the preview colour', () => {
    const f = rgbFixture({
      channels: RGB,
      extraChannels: [{ type: 'fixed', channel: 5, value: 200 }],
    })
    const dmx = { 1: 255, 2: 10, 3: 20, 4: 30, 5: 200 }
    expect(getDmxPreviewLightColor(f, dmx)).toEqual({ r: 10, g: 20, b: 30 })
  })

  it('ignores dimmer channels in the preview colour', () => {
    const f = rgbFixture({ channels: RGB, extraChannels: [{ type: 'dimmer', channel: 5 }] })
    const dmx = { 1: 255, 2: 10, 3: 20, 4: 30, 5: 255 }
    expect(getDmxPreviewLightColor(f, dmx)).toEqual({ r: 10, g: 20, b: 30 })
  })

  it('counts duplicate amber channels once (amber, not over-saturated yellow)', () => {
    // Two amber banks model one emitter (the publisher subtracts amber's triple once). Both at 255
    // must preview as amber (255,191,0), not (510,382,0) → clamped yellow (255,255,0).
    const f = rgbFixture({
      channels: RGB,
      extraChannels: [
        { type: 'amber', channel: 5 },
        { type: 'amber', channel: 6 },
      ],
    })
    const dmx = { 1: 255, 2: 0, 3: 0, 4: 0, 5: 255, 6: 255 }
    expect(getDmxPreviewLightColor(f, dmx)).toEqual({ r: 255, g: 191, b: 0 })
  })

  it('sums distinct emitter types rather than taking the brightest', () => {
    // Different types → both contribute; white (1,1,1) + amber (1,0.75,0) at 100 each.
    const f = rgbFixture({
      channels: RGB,
      extraChannels: [
        { type: 'white', channel: 5 },
        { type: 'amber', channel: 6 },
      ],
    })
    const dmx = { 1: 255, 2: 0, 3: 0, 4: 0, 5: 100, 6: 100 }
    // r = 100*1 + 100*1 = 200, g = 100*1 + 100*0.75 = 175, b = 100*1 + 100*0 = 100.
    expect(getDmxPreviewLightColor(f, dmx)).toEqual({ r: 200, g: 175, b: 100 })
  })

  it('follows a duplicate red bank driven on its own (DMX Console manual mode)', () => {
    // Console sliders move each channel independently, so an added bank must move the swatch.
    const f = rgbFixture({ channels: RGB, extraChannels: [{ type: 'red', channel: 5 }] })
    const dmx = { 1: 255, 2: 0, 3: 0, 4: 0, 5: 200 }
    expect(getDmxPreviewLightColor(f, dmx)).toEqual({ r: 200, g: 0, b: 0 })
  })

  it('counts a duplicate red bank once when it matches the base channel (publisher output)', () => {
    // The mixer writes every bank of a primary the same value; max() keeps that a no-op.
    const f = rgbFixture({ channels: RGB, extraChannels: [{ type: 'red', channel: 5 }] })
    const dmx = { 1: 255, 2: 200, 3: 0, 4: 0, 5: 200 }
    expect(getDmxPreviewLightColor(f, dmx)).toEqual({ r: 200, g: 0, b: 0 })
  })

  it('counts two white banks once', () => {
    // Both sit in the publisher's single white stage, so preview must not add them twice.
    const f = rgbFixture({
      channels: RGB,
      extraChannels: [
        { type: 'white', channel: 5 },
        { type: 'white', channel: 6 },
      ],
    })
    const dmx = { 1: 255, 2: 0, 3: 0, 4: 0, 5: 120, 6: 120 }
    expect(getDmxPreviewLightColor(f, dmx)).toEqual({ r: 120, g: 120, b: 120 })
  })
})

describe('getDmxPreviewLightColor on a fixture with no dimmer of its own', () => {
  const DIMMERLESS = { masterDimmer: 1, red: 1, green: 2, blue: 3 }

  it('shows its colour channels as they stand', () => {
    const f = rgbFixture({ channels: DIMMERLESS })
    expect(getDmxPreviewLightColor(f, { 1: 40, 2: 0, 3: 0 })).toEqual({ r: 40, g: 0, b: 0 })
  })

  it('shows blue on a par with a white channel while its red channel is dark', () => {
    const f = rgbFixture({ channels: DIMMERLESS, extraChannels: [{ type: 'white', channel: 4 }] })
    expect(getDmxPreviewLightColor(f, { 1: 0, 2: 0, 3: 200, 4: 0 })).toEqual({ r: 0, g: 0, b: 200 })
  })

  it('keeps the 3D off-state grey when every colour channel is dark', () => {
    const f = rgbFixture({ channels: DIMMERLESS })
    expect(getDmxPreviewLightColor(f, { 1: 0, 2: 0, 3: 0 }, true)).toEqual({ r: 48, g: 48, b: 52 })
  })

  it('shows its colour channels as they stand past a dimmer channel the writer leaves unwritten', () => {
    const f = rgbFixture({ channels: DIMMERLESS, extraChannels: [{ type: 'dimmer', channel: 4 }] })
    expect(getDmxPreviewLightColor(f, { 1: 40, 2: 0, 3: 0, 4: 0 })).toEqual({ r: 40, g: 0, b: 0 })
  })
})

describe('getDmxPreviewLightColor on a master address its strobe channel shares', () => {
  const f = rgbFixture({
    channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, strobeChannel: 1 },
  })

  it('shows it dark while the shared address is 0', () => {
    expect(getDmxPreviewLightColor(f, { 1: 0, 2: 255, 3: 0, 4: 128 })).toEqual({ r: 0, g: 0, b: 0 })
    expect(getDmxPreviewLightColor(f, { 1: 0, 2: 255, 3: 0, 4: 128 }, true)).toEqual({
      r: 48,
      g: 48,
      b: 52,
    })
  })

  it('shows its colour at the level of the shared address', () => {
    expect(getDmxPreviewLightColor(f, { 1: 192, 2: 255, 3: 0, 4: 128 })).toEqual({
      r: 192,
      g: 0,
      b: 96,
    })
  })

  describe('with a dimmer channel', () => {
    const dimmed = rgbFixture({
      channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, strobeChannel: 1 },
      extraChannels: [{ type: 'dimmer', channel: 5 }],
    })

    it('shows its colour at the level of the dimmer channel while the strobe channel is 0', () => {
      expect(getDmxPreviewLightColor(dimmed, { 1: 0, 2: 255, 3: 0, 4: 128, 5: 128 })).toEqual({
        r: 128,
        g: 0,
        b: 64,
      })
    })

    it('shows it dark, and the 3D off-state grey, while the dimmer channel is 0', () => {
      const dmx = { 1: 200, 2: 255, 3: 0, 4: 128, 5: 0 }
      expect(getDmxPreviewLightColor(dimmed, dmx)).toEqual({ r: 0, g: 0, b: 0 })
      expect(getDmxPreviewLightColor(dimmed, dmx, true)).toEqual({ r: 48, g: 48, b: 52 })
    })
  })

  it('shows the colour channels as they stand when a colour channel shares the address too', () => {
    const mixed = rgbFixture({
      channels: { masterDimmer: 1, red: 1, green: 2, blue: 3, strobeChannel: 1 },
    })
    expect(getDmxPreviewLightColor(mixed, { 1: 0, 2: 0, 3: 100 })).toEqual({ r: 0, g: 0, b: 100 })
  })
})

describe('getDmxPreviewLightColor on a custom light', () => {
  it('shows its colour channels as they stand when it has no dimmer channel', () => {
    const light = customFixture({
      extraChannels: [
        { type: 'red', channel: 1 },
        { type: 'blue', channel: 2 },
      ],
    })

    expect(getDmxPreviewLightColor(light, { 1: 128, 2: 0 })).toEqual({ r: 128, g: 0, b: 0 })
  })

  it('shows its colour at the level of its dimmer channel', () => {
    const light = customFixture({
      extraChannels: [
        { type: 'red', channel: 1 },
        { type: 'dimmer', channel: 4 },
      ],
    })

    expect(getDmxPreviewLightColor(light, { 1: 255, 4: 128 })).toEqual({ r: 128, g: 0, b: 0 })
  })

  it('shows grey at its dimmer level when it has no colour channel', () => {
    const light = customFixture({ extraChannels: [{ type: 'dimmer', channel: 1 }] })

    expect(getDmxPreviewLightColor(light, { 1: 100 })).toEqual({ r: 100, g: 100, b: 100 })
  })

  describe('with a dimmer channel on the address of another of its channels', () => {
    const amber = { red: 255, green: 128, blue: 0, pan: 0, tilt: 0 }
    const wireOf = (light: DmxLight, intensity: number, percent = 100) => {
      const wire: Record<number, number> = {}
      const writer = new FixtureChannelWriter()
      writer.beginRig([wire], null)
      writer.writeLight('l1', light, { ...amber, intensity }, null, false)
      const master = new MasterOutputState()
      master.setDimmerPercent(percent)
      return applyMasterToFrame(wire, buildMasterChannelPlan([light]), master)
    }

    it.each([
      [0, 100],
      [128, 100],
      [255, 100],
      [128, 50],
    ])(
      'shows what the par with its master on its red channel shows at intensity %s, fader %s',
      (intensity, percent) => {
        const onRed = customLight({
          extraChannels: [
            { type: 'dimmer', channel: 1 },
            { type: 'red', channel: 1 },
            { type: 'green', channel: 2 },
            { type: 'blue', channel: 3 },
          ],
        })
        const par = rgbLight({ channels: { masterDimmer: 1, red: 1, green: 2, blue: 3 } })

        expect(getDmxPreviewLightColor(onRed, wireOf(onRed, intensity, percent))).toEqual(
          getDmxPreviewLightColor(par, wireOf(par, intensity, percent)),
        )
      },
    )

    it('shows its colour as it stands past a fixed value on that address', () => {
      const onFixed = customLight({
        extraChannels: [
          { type: 'dimmer', channel: 1 },
          { type: 'fixed', channel: 1, value: 200 },
          { type: 'red', channel: 2 },
        ],
      })

      expect(getDmxPreviewLightColor(onFixed, wireOf(onFixed, 128))).toEqual({ r: 128, g: 0, b: 0 })
    })
  })

  it('lists its colour channels in the breakdown', () => {
    const light = customFixture({
      extraChannels: [
        { type: 'dimmer', channel: 1 },
        { type: 'amber', channel: 2 },
      ],
    })

    expect(getLightColorChannelBreakdown(light, { 2: 40 })?.map((entry) => entry.label)).toEqual([
      'Amber',
    ])
  })
})

describe('getDmxPreviewLightColor on a single channel light', () => {
  it('shows grey at the level of its master dimmer', () => {
    const light = singleChannelFixture({ channels: { masterDimmer: 7 } })
    expect(getDmxPreviewLightColor(light, { 7: 128 })).toEqual({ r: 128, g: 128, b: 128 })
  })

  it('keeps the 3D off-state grey while its master dimmer is 0', () => {
    const light = singleChannelFixture({ channels: { masterDimmer: 7 } })
    expect(getDmxPreviewLightColor(light, { 7: 0 }, true)).toEqual({ r: 48, g: 48, b: 52 })
  })

  it('has no colour channel breakdown', () => {
    const light = singleChannelFixture({ extraChannels: [{ type: 'dimmer', channel: 2 }] })
    expect(getLightColorChannelBreakdown(light, { 1: 255, 2: 255 })).toBeNull()
  })
})

describe('getDmxPreviewLightColor on a strobe whose strobe channel holds the master address', () => {
  it('shows grey at the level of its dimmer channel', () => {
    const strobe = strobeFixture({
      channels: { masterDimmer: 1, strobeChannel: 1 },
      extraChannels: [{ type: 'dimmer', channel: 3 }],
    })
    expect(getDmxPreviewLightColor(strobe, { 1: 0, 3: 200 })).toEqual({ r: 200, g: 200, b: 200 })
  })
})

describe('getDmxPreviewLightColor on a fixture with no valid master address', () => {
  it('shows it dark while its colour channels are lit', () => {
    const f = rgbFixture({ channels: { masterDimmer: 0, red: 1, green: 2, blue: 3 } })
    expect(getDmxPreviewLightColor(f, { 1: 255, 2: 0, 3: 0 })).toEqual({ r: 0, g: 0, b: 0 })
  })

  it('shows its colour at the level of a dimmer channel the writer fills', () => {
    const f = rgbFixture({
      channels: { masterDimmer: 0, red: 1, green: 2, blue: 3 },
      extraChannels: [{ type: 'dimmer', channel: 4 }],
    })
    expect(getDmxPreviewLightColor(f, { 1: 255, 2: 0, 3: 0, 4: 51 })).toEqual({ r: 51, g: 0, b: 0 })
  })
})

describe('getLightColorChannelBreakdown', () => {
  it('breaks a plain RGB fixture into its three primaries', () => {
    const breakdown = getLightColorChannelBreakdown(rgbFixture({ channels: RGB }), {
      2: 200,
      3: 80,
      4: 0,
    })!
    expect(breakdown).toEqual([
      { label: 'Red', value: 200, css: 'rgb(200, 0, 0)', borderCss: 'rgb(255, 0, 0)' },
      { label: 'Green', value: 80, css: 'rgb(0, 80, 0)', borderCss: 'rgb(0, 255, 0)' },
      { label: 'Blue', value: 0, css: 'rgb(0, 0, 0)', borderCss: 'rgb(0, 0, 255)' },
    ])
  })

  it('breaks down a moving head, whose pan/tilt are not colour channels', () => {
    const f = rgbMovingHeadFixture({ channels: { ...RGB, pan: 5, tilt: 6 } })
    const breakdown = getLightColorChannelBreakdown(f, { 2: 10, 5: 255, 6: 255 })!
    expect(breakdown.map((e) => e.label)).toEqual(['Red', 'Green', 'Blue'])
  })

  it('lists only the base primaries when the extras are all fixed channels', () => {
    const f = rgbFixture({
      channels: RGB,
      extraChannels: [{ type: 'fixed', channel: 5, value: 200 }],
    })
    const breakdown = getLightColorChannelBreakdown(f, { 5: 200 })!
    expect(breakdown.map((e) => e.label)).toEqual(['Red', 'Green', 'Blue'])
  })

  it('lists no swatch for a dimmer channel', () => {
    const f = rgbFixture({ channels: RGB, extraChannels: [{ type: 'dimmer', channel: 5 }] })
    const breakdown = getLightColorChannelBreakdown(f, { 5: 200 })!
    expect(breakdown.map((e) => e.label)).toEqual(['Red', 'Green', 'Blue'])
  })

  it('returns null for a colour-less strobe', () => {
    const f = strobeFixture({ extraChannels: [{ type: 'fixed', channel: 3, value: 10 }] })
    expect(getLightColorChannelBreakdown(f, {})).toBeNull()
  })

  it('returns null when every colour channel is unassigned, so no empty row renders', () => {
    const f = rgbFixture({ channels: { masterDimmer: 1, red: 0, green: 0, blue: 0 } })
    expect(getLightColorChannelBreakdown(f, {})).toBeNull()
  })

  it('lists the base primaries then each colour extra, numbered like the channel list', () => {
    const f = rgbFixture({
      channels: RGB,
      extraChannels: [
        { type: 'amber', channel: 5 },
        { type: 'red', channel: 6 },
        { type: 'fixed', channel: 7, value: 255 },
      ],
    })
    const dmx = { 1: 255, 2: 100, 3: 0, 4: 0, 5: 200, 6: 40, 7: 255 }
    const breakdown = getLightColorChannelBreakdown(f, dmx)!
    // The duplicate bank sits beside the primary it doubles, and the fixed channel is excluded.
    expect(breakdown.map((e) => e.label)).toEqual(['Red', 'Green', 'Blue', 'Amber', 'Red 2'])
    expect(breakdown.map((e) => e.value)).toEqual([100, 0, 0, 200, 40])
    expect(breakdown[0].css).toBe('rgb(100, 0, 0)')
    expect(breakdown[0].borderCss).toBe('rgb(255, 0, 0)')
    expect(breakdown[4].css).toBe('rgb(40, 0, 0)')
    expect(breakdown[4].borderCss).toBe('rgb(255, 0, 0)')
    // Amber's swatch uses the mixer's emitter primary (1, 0.75, 0).
    expect(breakdown[3].css).toBe('rgb(200, 150, 0)')
    expect(breakdown[3].borderCss).toBe('rgb(255, 191, 0)')
  })

  it('reads an unassigned extra channel as 0 rather than following channel 0', () => {
    const f = rgbFixture({ channels: RGB, extraChannels: [{ type: 'amber', channel: 0 }] })
    const breakdown = getLightColorChannelBreakdown(f, { 0: 255, 2: 10 })!
    expect(breakdown.at(-1)).toEqual({
      label: 'Amber',
      value: 0,
      css: 'rgb(0, 0, 0)',
      borderCss: 'rgb(255, 191, 0)',
    })
  })

  it('is not scaled by the master dimmer, so channels stay readable while it rides', () => {
    const f = rgbFixture({ channels: RGB, extraChannels: [{ type: 'amber', channel: 5 }] })
    const dark = getLightColorChannelBreakdown(f, { 1: 0, 2: 255, 5: 255 })!
    const lit = getLightColorChannelBreakdown(f, { 1: 255, 2: 255, 5: 255 })!
    expect(dark).toEqual(lit)
  })
})

describe('preview matches the published wire values', () => {
  const SHAPES: Array<{ label: string; light: RgbFixture }> = [
    { label: 'plain RGB', light: rgbFixture({ channels: RGB }) },
    {
      label: 'RGB + white (the migrated RGBW shape)',
      light: rgbFixture({ channels: RGB, extraChannels: [{ type: 'white', channel: 5 }] }),
    },
    {
      label: 'RGB + amber',
      light: rgbFixture({ channels: RGB, extraChannels: [{ type: 'amber', channel: 5 }] }),
    },
    {
      label: 'RGB + two white banks',
      light: rgbFixture({
        channels: RGB,
        extraChannels: [
          { type: 'white', channel: 5 },
          { type: 'white', channel: 6 },
        ],
      }),
    },
    {
      label: 'RGB + white + amber + uv',
      light: rgbFixture({
        channels: RGB,
        extraChannels: [
          { type: 'white', channel: 5 },
          { type: 'amber', channel: 6 },
          { type: 'uv', channel: 7 },
        ],
      }),
    },
    {
      label: 'RGB + amber + duplicate red banks',
      light: rgbFixture({
        channels: RGB,
        extraChannels: [
          { type: 'amber', channel: 5 },
          { type: 'red', channel: 6 },
          { type: 'red', channel: 7 },
          { type: 'fixed', channel: 8, value: 200 },
        ],
      }),
    },
  ]

  const COLORS: Array<[number, number, number]> = [
    [255, 255, 255],
    [255, 191, 64],
    [200, 100, 50],
    [255, 0, 0],
    [0, 255, 0],
    [0, 0, 255],
    [128, 0, 128],
    [255, 127, 0],
    [127, 255, 0],
    [64, 64, 64],
    [0, 0, 0],
  ]

  /** The DMX a fixture publishes for one colour at full master dimmer, via the publisher's rules. */
  function publishToDmx(
    light: RgbFixture,
    [red, green, blue]: [number, number, number],
  ): Record<number, number> {
    const dmx: Record<number, number> = { 1: 255 }
    const plan = buildChannelMixPlan(light)
    const { channels } = light
    if (plan) {
      applyChannelMixPlan(plan, red, green, blue, (channel, value) => {
        dmx[channel] = value
      })
      for (const fw of plan.fixedWrites) dmx[fw.channel] = fw.value
    } else {
      // Legacy path: the named colour channels take the cue colour directly.
      dmx[channels.red] = red
      dmx[channels.green] = green
      dmx[channels.blue] = blue
    }
    return dmx
  }

  for (const shape of SHAPES) {
    it(`${shape.label}: preview reconstructs the cue colour`, () => {
      for (const color of COLORS) {
        const dmx = publishToDmx(shape.light, color)
        const preview = getDmxPreviewLightColor(shape.light, dmx)
        const [r, g, b] = color
        // Rounding slack only — both sides share EMITTER_PRIMARIES, so the mix is exact in floats.
        expect(Math.abs(preview.r - r)).toBeLessThanOrEqual(2)
        expect(Math.abs(preview.g - g)).toBeLessThanOrEqual(2)
        expect(Math.abs(preview.b - b)).toBeLessThanOrEqual(2)
      }
    })
  }
})
