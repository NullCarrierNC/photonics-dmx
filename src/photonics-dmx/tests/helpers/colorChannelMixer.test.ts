/**
 * Colour channel mixer tests.
 *
 * The mixer decomposes the engine's internal RGB into a fixture's declared extra colour channels
 * (white / amber / orange / lime / uv), duplicate red/green/blue banks, and pinned "fixed"
 * channels, using substitution (energy moves out of RGB into the emitters). These tests pin the
 * worked vectors used to design it, the reconstruction/bounds invariants, and the "no extras → no
 * plan" contract that leaves a plain fixture on the per-channel path. Strobes opt into an additive
 * mode where white's drive is not charged to the RGB residual, covered in its own block.
 */
import { describe, expect, it } from '@jest/globals'
import {
  applyChannelMixPlan,
  buildChannelMixPlan,
  EMITTER_PRIMARIES,
} from '../../helpers/colorChannelMixer'
import {
  type DmxFixture,
  type ExtraChannel,
  type ExtraChannelType,
  type MixableChannelType,
  type RgbFixture,
} from '../../types'
import {
  customFixture,
  rgbFixture,
  rgbMovingHeadFixture,
  singleChannelFixture,
  strobeFixture,
} from './testFixtures'

function extra(type: ExtraChannelType, channel: number, value?: number): ExtraChannel {
  return value === undefined ? { type, channel } : { type, channel, value }
}

/** Runs the mixer over a fixture and returns the channel→value map produced by applyChannelMixPlan. */
function mix(fixture: DmxFixture, r: number, g: number, b: number): Record<number, number> {
  const plan = buildChannelMixPlan(fixture)
  const out: Record<number, number> = {}
  if (plan) applyChannelMixPlan(plan, r, g, b, (ch, v) => (out[ch] = v))
  return out
}

/** As {@link mix}, in the additive-white mode the publisher selects for strobe frames. */
function mixAdditive(fixture: DmxFixture, r: number, g: number, b: number): Record<number, number> {
  const plan = buildChannelMixPlan(fixture)
  const out: Record<number, number> = {}
  if (plan) applyChannelMixPlan(plan, r, g, b, (ch, v) => (out[ch] = v), true)
  return out
}

const RGB_CHANNELS = { masterDimmer: 1, red: 2, green: 3, blue: 4 }

function withExtras(extraChannels: ExtraChannel[]): RgbFixture {
  return rgbFixture({ channels: RGB_CHANNELS, extraChannels })
}

/**
 * An RGBW fixture as rigs store it: RGB plus a white extra on channel 5. The mixer drives a white
 * extra as an RGBW fixture's white channel, which the RGBW expectations below hold it to.
 */
function rgbwFixture(extras: ExtraChannel[] = []): DmxFixture {
  return withExtras([extra('white', 5), ...extras])
}

describe('buildChannelMixPlan: when a plan is needed', () => {
  it('returns null for a plain RGB fixture (legacy path, bit-for-bit)', () => {
    expect(buildChannelMixPlan(rgbFixture({ channels: RGB_CHANNELS }))).toBeNull()
  })

  it('returns null for an RGB fixture that only has a hardware strobe channel', () => {
    const f = rgbFixture({ channels: { ...RGB_CHANNELS, strobeChannel: 5 } })
    expect(buildChannelMixPlan(f)).toBeNull()
  })

  it('returns null for an RGB moving head (pan/tilt are not colour channels)', () => {
    const f = rgbMovingHeadFixture({ channels: { ...RGB_CHANNELS, pan: 5, tilt: 6 } })
    expect(buildChannelMixPlan(f)).toBeNull()
  })

  it('returns null for a dedicated strobe fixture with no extras', () => {
    const f = strobeFixture()
    expect(buildChannelMixPlan(f)).toBeNull()
  })

  it('returns a plan for an RGBW-shaped fixture (drives its white channel)', () => {
    const plan = buildChannelMixPlan(rgbwFixture())
    expect(plan).not.toBeNull()
    expect(plan!.stages.some((s) => s.channels.includes(5))).toBe(true)
  })

  it('returns null when a template only has unassigned (channel 0) extras', () => {
    const f = withExtras([extra('white', 0), extra('amber', 0)])
    expect(buildChannelMixPlan(f)).toBeNull()
  })
})

describe('applyChannelMixPlan: worked vectors', () => {
  it('1: RGBW (255,191,64) → white=64, red=191, green=127, blue=0', () => {
    const out = mix(rgbwFixture(), 255, 191, 64)
    expect(out).toEqual({ 5: 64, 2: 191, 3: 127, 4: 0 })
  })

  it('2: RGBW (255,255,255) → white=255, rgb=0', () => {
    const out = mix(rgbwFixture(), 255, 255, 255)
    expect(out).toEqual({ 5: 255, 2: 0, 3: 0, 4: 0 })
  })

  it('3: RGBW (200,100,50) → white=50, red=150, green=50, blue=0', () => {
    const out = mix(rgbwFixture(), 200, 100, 50)
    expect(out).toEqual({ 5: 50, 2: 150, 3: 50, 4: 0 })
  })

  it('4: RGB+amber (255,191,0) → amber=255, rgb=0', () => {
    const f = withExtras([extra('amber', 5)])
    expect(mix(f, 255, 191, 0)).toEqual({ 5: 255, 2: 0, 3: 0, 4: 0 })
  })

  it('5: RGBW+amber (255,223,128) → white=128, amber=127, rgb=0', () => {
    const f = rgbwFixture([extra('amber', 6)])
    expect(mix(f, 255, 223, 128)).toEqual({ 5: 128, 6: 127, 2: 0, 3: 0, 4: 0 })
  })

  it('6: RGB+uv (128,0,128) → uv=128, red=64, green=0, blue=0', () => {
    const f = withExtras([extra('uv', 5)])
    expect(mix(f, 128, 0, 128)).toEqual({ 5: 128, 2: 64, 3: 0, 4: 0 })
  })

  it('8a: RGB+uv (255,0,0) → uv stays dark, red=255', () => {
    const f = withExtras([extra('uv', 5)])
    expect(mix(f, 255, 0, 0)).toEqual({ 5: 0, 2: 255, 3: 0, 4: 0 })
  })

  it('8b: RGB+uv (0,0,255) → uv stays dark, blue=255', () => {
    const f = withExtras([extra('uv', 5)])
    expect(mix(f, 0, 0, 255)).toEqual({ 5: 0, 2: 0, 3: 0, 4: 255 })
  })

  it('9: RGB+orange (255,127,0) → orange=254, red=1', () => {
    const f = withExtras([extra('orange', 5)])
    expect(mix(f, 255, 127, 0)).toEqual({ 5: 254, 2: 1, 3: 0, 4: 0 })
  })

  it('10: RGB+lime (127,255,0) → lime=254, green=1', () => {
    const f = withExtras([extra('lime', 5)])
    expect(mix(f, 127, 255, 0)).toEqual({ 5: 254, 2: 0, 3: 1, 4: 0 })
  })

  it('11: RGB+amber+2×extra red (255,127,0) → amber=169, every red bank=86', () => {
    const f = withExtras([extra('amber', 5), extra('red', 6), extra('red', 7)])
    // amber on ch5, named red ch2, extra reds ch6/ch7 all identical.
    expect(mix(f, 255, 127, 0)).toEqual({ 5: 169, 2: 86, 6: 86, 7: 86, 3: 0, 4: 0 })
  })
})

describe('applyChannelMixPlan: white precedence and duplicates', () => {
  it('white extracts before the narrower emitters, which take only what it leaves', () => {
    // Stage order is white first, so a neutral target is carried entirely by white and amber gets
    // nothing. The narrower emitter only ever colours the remainder.
    const f = withExtras([extra('white', 5), extra('amber', 6)])
    expect(mix(f, 255, 255, 255)).toEqual({ 5: 255, 6: 0, 2: 0, 3: 0, 4: 0 })
  })

  it('two amber banks receive the same value and the triple is subtracted once', () => {
    const f = withExtras([extra('amber', 5), extra('amber', 6)])
    const out = mix(f, 255, 191, 0)
    expect(out[5]).toBe(255)
    expect(out[6]).toBe(255)
    // Subtracted once: the residual matches the single-amber vector (#4), not double.
    expect([out[2], out[3], out[4]]).toEqual([0, 0, 0])
  })
})

describe('applyChannelMixPlan: additive white (strobe mode)', () => {
  it('drives white and rgb together on a neutral flash instead of white alone', () => {
    // Substitution vector #2 puts the whole flash on white and leaves rgb dark.
    expect(mixAdditive(rgbwFixture(), 255, 255, 255)).toEqual({ 5: 255, 2: 255, 3: 255, 4: 255 })
  })

  it('leaves rgb at the flash colour while white still carries its own drive', () => {
    // Same white value as vector #1; the residual is no longer charged for it.
    expect(mixAdditive(rgbwFixture(), 255, 191, 64)).toEqual({ 5: 64, 2: 255, 3: 191, 4: 64 })
    expect(mixAdditive(rgbwFixture(), 255, 128, 128)).toEqual({ 5: 128, 2: 255, 3: 128, 4: 128 })
  })

  it('changes nothing for a saturated flash, where white has no drive to add back', () => {
    const f = rgbwFixture()
    expect(mixAdditive(f, 255, 0, 0)).toEqual(mix(f, 255, 0, 0))
  })

  it('leaves the narrower emitters substituting, so an RGBWA flash keeps its hue', () => {
    // Amber still extracts from the post-white remainder, holding its vector #5 value.
    const f = rgbwFixture([extra('amber', 6)])
    expect(mixAdditive(f, 255, 223, 128)).toEqual({ 5: 128, 6: 127, 2: 128, 3: 128, 4: 128 })
  })

  it('is inert on a fixture with no white emitter', () => {
    const uv = withExtras([extra('uv', 5)])
    expect(mixAdditive(uv, 128, 0, 128)).toEqual(mix(uv, 128, 0, 128))
    const amber = withExtras([extra('amber', 5)])
    expect(mixAdditive(amber, 255, 191, 0)).toEqual(mix(amber, 255, 191, 0))
  })

  it('adds back once when two white banks share a drive', () => {
    const f = rgbwFixture([extra('white', 6)])
    expect(mixAdditive(f, 255, 191, 64)).toEqual({ 5: 64, 6: 64, 2: 255, 3: 191, 4: 64 })
  })

  it('returns rgb to the flash colour exactly, never above it', () => {
    const fixtures = [
      rgbwFixture(),
      rgbwFixture([extra('amber', 6)]),
      rgbwFixture([extra('uv', 6)]),
    ]
    for (const f of fixtures) {
      for (let r = 0; r <= 255; r += 17) {
        for (let g = 0; g <= 255; g += 17) {
          for (let b = 0; b <= 255; b += 17) {
            const out = mixAdditive(f, r, g, b)
            for (const value of Object.values(out)) {
              expect(Number.isInteger(value)).toBe(true)
              expect(value).toBeGreaterThanOrEqual(0)
              expect(value).toBeLessThanOrEqual(255)
            }
            // The add-back restores at most the input colour; later emitters still take a share.
            expect(out[2]).toBeLessThanOrEqual(r)
            expect(out[3]).toBeLessThanOrEqual(g)
            expect(out[4]).toBeLessThanOrEqual(b)
          }
        }
      }
    }
  })
})

describe('fixed channels', () => {
  it('collects fixed channels into fixedWrites with a clamped value, not into stages', () => {
    const f = withExtras([extra('fixed', 5, 42)])
    const plan = buildChannelMixPlan(f)!
    expect(plan.stages).toHaveLength(0)
    expect(plan.fixedWrites).toEqual([{ channel: 5, value: 42 }])
  })

  it('clamps an out-of-range fixed value into 0 to 255', () => {
    const f = withExtras([extra('fixed', 5, 999)])
    expect(buildChannelMixPlan(f)!.fixedWrites).toEqual([{ channel: 5, value: 255 }])
  })

  it('a fixed value of 0 is valid and still emitted', () => {
    const f = withExtras([extra('fixed', 5, 0)])
    expect(buildChannelMixPlan(f)!.fixedWrites).toEqual([{ channel: 5, value: 0 }])
  })
})

describe('dimmer channels', () => {
  it('creates no plan on their own', () => {
    expect(buildChannelMixPlan(withExtras([extra('dimmer', 5), extra('dimmer', 6)]))).toBeNull()
    expect(buildChannelMixPlan(strobeFixture({ extraChannels: [extra('dimmer', 3)] }))).toBeNull()
  })

  it('join no stage or colour bank beside a colour extra', () => {
    const plan = buildChannelMixPlan(withExtras([extra('dimmer', 5), extra('white', 6)]))!
    expect(plan.stages.map((stage) => stage.channels)).toEqual([[6]])
    expect([plan.redChannels, plan.greenChannels, plan.blueChannels]).toEqual([[2], [3], [4]])
    expect(plan.fixedWrites).toEqual([])
    expect(mix(withExtras([extra('dimmer', 5), extra('white', 6)]), 200, 200, 200)).toEqual({
      2: 0,
      3: 0,
      4: 0,
      6: 200,
    })
  })

  it('are never reported, assigned or not', () => {
    const plan = buildChannelMixPlan(
      withExtras([extra('dimmer', 0), extra('dimmer', 600), extra('fixed', 7, 1)]),
    )!
    expect(plan.invalidChannels).toEqual([])
    expect(buildChannelMixPlan(withExtras([extra('dimmer', 600)]))).toBeNull()
  })
})

describe('invalid channels and strobe device class', () => {
  it('excludes out-of-range extra channel numbers and records them', () => {
    const f = withExtras([extra('amber', 600), extra('white', 5)])
    const plan = buildChannelMixPlan(f)!
    expect(plan.invalidChannels).toEqual(['extra channel 1 (amber)'])
    // Only the valid white extra produced a stage.
    expect(plan.stages.every((s) => s.channels.every((c) => c === 5))).toBe(true)
  })

  it('leaves a channel at 0 out of the plan and records nothing for it', () => {
    const f = withExtras([extra('uv', 0), extra('white', 5), extra('red', 0), extra('fixed', 0, 9)])
    const plan = buildChannelMixPlan(f)!
    expect(plan.invalidChannels).toEqual([])
    expect(plan.stages.map((stage) => stage.channels)).toEqual([[5]])
    expect(plan.redChannels).toEqual([2])
    expect(plan.fixedWrites).toEqual([])
  })

  it('leaves a strobe speed channel out of the colour', () => {
    const f = customFixture({
      extraChannels: [extra('red', 1), extra('strobe', 2), extra('white', 3)],
    })
    const plan = buildChannelMixPlan(f)!

    expect(plan.invalidChannels).toEqual([])
    expect(plan.redChannels).toEqual([1])
    expect(plan.stages.map((stage) => stage.channels)).toEqual([[3]])
  })

  it('builds no plan for a fixture whose added channels are all at 0', () => {
    expect(buildChannelMixPlan(withExtras([extra('amber', 0), extra('fixed', 0, 9)]))).toBeNull()
    expect(buildChannelMixPlan(strobeFixture({ extraChannels: [extra('red', 0)] }))).toBeNull()
  })

  it('still returns a plan when every extra is excluded, so the caller can report it', () => {
    // Otherwise the exclusions are dropped with the plan and the user is never told why their
    // channel is dead. The plan has no stages, so it mixes to the legacy values.
    const f = withExtras([extra('amber', 600)])
    const plan = buildChannelMixPlan(f)!
    expect(plan.invalidChannels).toHaveLength(1)
    expect(plan.stages).toHaveLength(0)
    expect(mix(f, 255, 191, 0)).toEqual({ 2: 255, 3: 191, 4: 0 })
  })

  it('a dedicated strobe fixture honours fixed extras but never colour extras', () => {
    const f = strobeFixture({ extraChannels: [extra('fixed', 3, 200), extra('red', 4)] })
    const plan = buildChannelMixPlan(f)!
    expect(plan.fixedWrites).toEqual([{ channel: 3, value: 200 }])
    expect(plan.redChannels).toHaveLength(0)
    expect(plan.stages).toHaveLength(0)
    expect(plan.invalidChannels).toHaveLength(1) // the red extra
  })

  it('a single channel light honours fixed extras but never colour extras', () => {
    const f = singleChannelFixture({
      extraChannels: [extra('fixed', 3, 200), extra('amber', 4), extra('dimmer', 5)],
    })
    const plan = buildChannelMixPlan(f)!
    expect(plan.fixedWrites).toEqual([{ channel: 3, value: 200 }])
    expect(plan.stages).toHaveLength(0)
    expect(plan.invalidChannels).toEqual(['extra channel 2 (amber)'])
  })

  it('returns null for a single channel light with no extras', () => {
    expect(buildChannelMixPlan(singleChannelFixture())).toBeNull()
  })
})

describe('input sanitisation', () => {
  it('treats NaN colour components as 0 (never poisons the buffer)', () => {
    const f = rgbwFixture()
    const out = mix(f, Number.NaN, 100, 50)
    for (const v of Object.values(out)) {
      expect(Number.isInteger(v)).toBe(true)
      expect(v).toBeGreaterThanOrEqual(0)
      expect(v).toBeLessThanOrEqual(255)
    }
  })

  it('clamps negative colour components to 0 rather than inflating siblings', () => {
    const f = rgbwFixture()
    // Legacy would clamp red to 0; white = min(0,100,200)=0, residual green/blue untouched.
    expect(mix(f, -5, 100, 200)).toEqual({ 5: 0, 2: 0, 3: 100, 4: 200 })
  })
})

describe('white=0 matches legacy', () => {
  it('an unassigned white channel produces no plan (legacy RGB path)', () => {
    const f = withExtras([extra('white', 0)])
    // No valid white channel → no stage, nothing else to mix → null plan → the publisher's legacy
    // path writes full RGB and never touches white, exactly as before this feature.
    expect(buildChannelMixPlan(f)).toBeNull()
  })
})

describe('reconstruction and bounds invariants', () => {
  const LEVELS = [0, 1, 64, 127, 128, 191, 254, 255]
  const EMITTER_SETS: Array<{ label: string; extras: ExtraChannel[] }> = [
    { label: 'RGB+white', extras: [extra('white', 5)] },
    { label: 'RGB+amber', extras: [extra('amber', 5)] },
    {
      label: 'RGB+two white banks',
      extras: [extra('white', 5), extra('white', 6)],
    },
    {
      label: 'RGB+white+amber+uv',
      extras: [extra('white', 5), extra('amber', 6), extra('uv', 7)],
    },
  ]

  for (const set of EMITTER_SETS) {
    it(`${set.label}: outputs are ints in 0 to 255 and reconstruct the input within rounding slack`, () => {
      const fixture = withExtras(set.extras)
      const plan = buildChannelMixPlan(fixture)
      expect(plan).not.toBeNull()

      for (const r of LEVELS)
        for (const g of LEVELS)
          for (const b of LEVELS) {
            const out = mix(fixture, r, g, b)
            for (const value of Object.values(out)) {
              expect(Number.isInteger(value)).toBe(true)
              expect(value).toBeGreaterThanOrEqual(0)
              expect(value).toBeLessThanOrEqual(255)
            }

            // Reconstruct perceived RGB. Count each stage once (its channels all share one drive
            // value and the triple is subtracted once), then add the residual once from a
            // representative red/green/blue channel.
            let rr = 0
            let gg = 0
            let bb = 0
            for (const s of plan!.stages) {
              const v = out[s.channels[0]] ?? 0
              rr += v * s.er
              gg += v * s.eg
              bb += v * s.eb
            }
            if (plan!.redChannels.length) rr += out[plan!.redChannels[0]] ?? 0
            if (plan!.greenChannels.length) gg += out[plan!.greenChannels[0]] ?? 0
            if (plan!.blueChannels.length) bb += out[plan!.blueChannels[0]] ?? 0

            expect(Math.abs(rr - r)).toBeLessThanOrEqual(3)
            expect(Math.abs(gg - g)).toBeLessThanOrEqual(3)
            expect(Math.abs(bb - b)).toBeLessThanOrEqual(3)
          }
    })
  }

  it('every single-type emitter primary has a component of exactly 1.0 (drive never exceeds 255)', () => {
    for (const type of Object.keys(EMITTER_PRIMARIES) as MixableChannelType[]) {
      expect(Math.max(...EMITTER_PRIMARIES[type])).toBe(1)
    }
  })
})
